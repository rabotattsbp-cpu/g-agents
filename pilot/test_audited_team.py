import json,tempfile,unittest
from pathlib import Path
from .audit_client import AuditSession,AuditUnavailable
from .retention_lab import retention_lab
from . import team
from .infer import run as infer
from .run import run

class AuditedTeamTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.ledger=self.root/"audit";self.ledger.mkdir(mode=0o700)
        self.export=self.root/"export";self.export.mkdir(mode=0o700)
        self.config,self.store,self.receiver=self.enterContext(retention_lab(self.root/"receiver"))
        self.audit=AuditSession(self.ledger,self.export,self.config)
        self.addCleanup(lambda:self.audit.abort() if not self.audit.closed else None)
        self.calls=[]
    def infer(self,task,path):
        self.calls.append(task)
        p={"expression":'s.toLocaleLowerCase("ru").replaceAll("ё","е")'} if task=="mapping" else {"first":"start","second":"end"}
        self.audit.invoke("model.infer",{"task":task},lambda:p)
        path.write_text(json.dumps(p))
    def review(self,path,task):
        p=team.read_proposal(path,task);n,m=team.COUNTS[task]
        return {"task":task,"actor":team.ROLES[task],"reviewer":"inspector","proposal_sha256":team.digest(p),"checks":n,"review_checks":m,"original_unchanged":True,"archive_unchanged":True,"candidate_sha256":"a"*64}
    def test_all_roles_retained_and_complete(self):
        result=team.execute(self.root/"team",self.infer,self.review,lambda _:None,perform=self.audit.invoke)
        self.assertEqual(len(result),3)
        state=self.audit.finish()
        latest=json.loads(sorted(self.store.glob("checkpoint-*.json"))[-1].read_text())
        self.assertEqual(state["sequence"],18)
        self.assertEqual(latest["sequence"],18)
        self.assertEqual(latest["head"],state["head"])
    def test_receiver_offline_blocks_assignment_and_model(self):
        self.receiver.kill();self.receiver.wait(timeout=10)
        with self.assertRaises(AuditUnavailable):
            team.execute(self.root/"team",self.infer,self.review,lambda _:None,perform=self.audit.invoke)
        self.assertEqual(self.calls,[])
    def test_lost_review_ack_blocks_next_task(self):
        def review(path,task):
            r=self.review(path,task)
            self.receiver.kill();self.receiver.wait(timeout=10)
            return r
        with self.assertRaises(AuditUnavailable):
            team.execute(self.root/"team",self.infer,review,lambda _:None,perform=self.audit.invoke)
        self.assertEqual(self.calls,["mapping"])
        self.assertFalse((self.root/"team"/"combined.json").exists())
    def test_direct_runtime_paths_require_audit(self):
        with self.assertRaises(PermissionError):infer("unused")
        with self.assertRaises(PermissionError):run("unused")
