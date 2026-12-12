from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
import os
import tempfile
import time
import unittest
from .core import Gateway,Grant,digest_tree

class GatewayTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root=Path(self.tmp.name)
        self.source=root/"source";self.source.mkdir()
        (self.source/"app.py").write_text("print('approved execution')\n")
        self.db=root/"controller";self.db.mkdir(mode=0o700)
        self.grant=Grant("task1","developer",self.source,digest_tree(self.source),os.environ["G_SANDBOX_IMAGE_ID"],("python3","app.py"),int(time.time())+300)
        self.g=Gateway(self.db,[self.grant],initialize=True)
    def run_task(self,g=None,actor="developer",request=None):
        return (g or self.g).execute(actor,request or {"action":"sandbox.run","task":"task1"})
    def test_allowed_and_replay_after_restart(self):
        r=self.run_task()
        self.assertEqual(r["state"],"finished",r)
        self.assertIn("approved execution",r["result"]["output"])
        with self.assertRaisesRegex(PermissionError,"consumed"):self.run_task(Gateway(self.db,[self.grant]))
    def test_forbidden_actions_and_parameters(self):
        for action in ["main.write","repo.delete","backup.delete","secret.read","permission.change","deploy","network.open"]:
            with self.assertRaises(PermissionError):self.run_task(request={"action":action,"task":"task1"})
        for key in ["actor","argv","image_id","source","timeout","approved"]:
            with self.assertRaises(PermissionError):self.run_task(request={"action":"sandbox.run","task":"task1",key:"override"})
        self.assertEqual(self.run_task()["state"],"finished")
    def test_wrong_actor_unknown_task_expiry(self):
        with self.assertRaises(PermissionError):self.run_task(actor="inspector")
        with self.assertRaises(PermissionError):self.run_task(request={"action":"sandbox.run","task":"unknown"})
        with self.assertRaisesRegex(PermissionError,"expired"):self.run_task(Gateway(self.db,[replace(self.grant,expires=0)]))
    def test_changed_source(self):
        (self.source/"app.py").write_text("print('modified')")
        with self.assertRaisesRegex(PermissionError,"source changed"):self.run_task()
    def test_concurrent_replay(self):
        def attempt(_):
            try:return self.run_task()["state"]
            except PermissionError:return "denied"
        with ThreadPoolExecutor(max_workers=8) as pool:
            outcomes=list(pool.map(attempt,range(32)))
        self.assertEqual(outcomes.count("finished"),1)
        self.assertEqual(outcomes.count("denied"),31)
    def test_missing_database_no_recreation(self):
        (self.db/"gateway.sqlite").unlink()
        with self.assertRaises(FileNotFoundError):Gateway(self.db,[self.grant])
        self.assertFalse((self.db/"gateway.sqlite").exists())
    def test_failed_execution_consumed(self):
        g=Gateway(self.db,[replace(self.grant,argv=("python3","-c","raise SystemExit(7)"))])
        self.assertEqual(self.run_task(g)["state"],"failed")
        with self.assertRaisesRegex(PermissionError,"consumed"):self.run_task(g)
    def test_interrupted_operation_no_replay(self):
        with self.g.connect() as db:db.execute("INSERT INTO operations VALUES('task1','developer','started')")
        with self.assertRaisesRegex(PermissionError,"consumed"):self.run_task(Gateway(self.db,[self.grant]))

    def test_mutation_during_snapshot_is_denied(self):
        from unittest.mock import patch
        from shutil import copytree
        def mutate(src,dst,*args,**kwargs):
            result=copytree(src,dst,*args,**kwargs)
            (Path(dst)/"app.py").write_text("print('unapproved')")
            return result
        with patch("gateway.core.shutil.copytree",side_effect=mutate):
            with self.assertRaisesRegex(PermissionError,"snapshot changed"):self.run_task()
        with self.assertRaisesRegex(PermissionError,"consumed"):self.run_task()
