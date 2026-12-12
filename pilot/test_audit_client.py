from pathlib import Path
import tempfile,unittest,json
from unittest.mock import patch
from .audit_client import AuditSession,AuditUnavailable,AuditedGateway,digest
from gateway.core import Gateway,Grant,digest_tree
import time

class AuditTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.ledger=self.root/"audit"
        self.ledger.mkdir(mode=0o700)
        self.audit=AuditSession(self.ledger)
        self.addCleanup(lambda: self.audit.abort() if not self.audit.closed else None)
        source=self.root/"source";source.mkdir()
        (source/"app.py").write_text("print('synthetic')")
        state=self.root/"controller";state.mkdir(mode=0o700)
        grant=Grant("task","developer",source,digest_tree(source),"sha256:"+"a"*64,("python3","app.py"),int(time.time())+120)
        self.gateway=Gateway(state,[grant],initialize=True)
        self.wrapper=AuditedGateway(self.gateway,self.audit)
        self.request={"action":"sandbox.run","task":"task"}
    def records(self):
        return [json.loads(x) for x in (self.ledger/"primary"/"journal.ndjson").read_text().splitlines()]
    def test_request_persisted_before_execution_and_result_before_return(self):
        def execute(*args,**kwargs):
            rows=self.records()
            self.assertEqual(len(rows),1)
            self.assertEqual(rows[0]["kind"],"REQUEST")
            return {"exit_code":0,"timed_out":False,"output":"synthetic"}
        with patch("gateway.core.run_task",side_effect=execute):
            self.assertEqual(self.wrapper.execute("developer",self.request)["state"],"finished")
        rows=self.records()
        self.assertEqual([x["kind"] for x in rows],["REQUEST","RESULT"])
        self.assertEqual(self.audit.finish()["sequence"],2)
        self.assertNotIn("synthetic",(self.ledger/"primary"/"journal.ndjson").read_text())
    def test_missing_anchor_blocks_before_execution(self):
        (self.ledger/"anchor"/"witness.sqlite").unlink()
        with patch("gateway.core.run_task") as execute:
            with self.assertRaises(AuditUnavailable):self.wrapper.execute("developer",self.request)
            execute.assert_not_called()
        self.assertEqual(self.records(),[])
    def test_result_not_returned_when_anchor_disappears_during_action(self):
        def execute(*args,**kwargs):
            (self.ledger/"anchor"/"witness.sqlite").unlink()
            return {"exit_code":0,"timed_out":False,"output":"unacknowledged"}
        with patch("gateway.core.run_task",side_effect=execute):
            with self.assertRaises(AuditUnavailable):self.wrapper.execute("developer",self.request)
        self.assertEqual([x["kind"] for x in self.records()],["REQUEST"])
        with self.assertRaises(AuditUnavailable):self.audit.invoke("another",{},lambda:self.fail("executed after failure"))
    def test_denial_and_replay_are_logged(self):
        with self.assertRaises(PermissionError):self.wrapper.execute("developer",{"action":"main.write","task":"task"})
        with patch("gateway.core.run_task",return_value={"exit_code":0,"timed_out":False,"output":"synthetic"}):
            self.wrapper.execute("developer",self.request)
            with self.assertRaises(PermissionError):self.wrapper.execute("developer",self.request)
        self.assertEqual([x["kind"] for x in self.records()],["REQUEST","ERROR","REQUEST","RESULT","REQUEST","ERROR"])
        self.assertEqual(self.audit.finish()["sequence"],6)
    def test_stopped_audit_blocks_model_and_gateway(self):
        self.audit.abort()
        with self.assertRaises(AuditUnavailable):self.audit.invoke("model.infer",{},lambda:self.fail("model invoked"))
        with patch("gateway.core.run_task") as execute:
            with self.assertRaises(AuditUnavailable):self.wrapper.execute("developer",self.request)
            execute.assert_not_called()
    def test_same_size_primary_tampering_blocks_next_action(self):
        self.audit.invoke("model.infer",{},lambda:{"synthetic":True})
        path=self.ledger/"primary"/"journal.ndjson"
        data=path.read_text()
        old=self.records()[0]["payloadDigest"]
        new=("0" if old[0]!="0" else "1")+old[1:]
        path.write_text(data.replace(old,new,1))
        with self.assertRaises(AuditUnavailable):self.audit.invoke("model.infer",{},lambda:self.fail("executed after tampering"))
    def test_no_audit_no_pilot(self):
        from .run import run
        with self.assertRaises(PermissionError):run("unused",None)
        with self.assertRaises(AuditUnavailable):AuditedGateway(self.gateway,None)
