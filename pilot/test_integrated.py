import tempfile,unittest
from pathlib import Path
from .integrated import Protocol,STAGES,MODEL_ROLES
from .audit_client import AuditSession,AuditUnavailable
from .retention_lab import retention_lab

class Recorder:
    def __init__(self):self.records=[]
    def append(self,kind,value):
        self.records.append((kind,value))
        return str(len(self.records))

def begin(i):
    return {"type":"begin","index":i,"action":STAGES[i],"details":{"role":MODEL_ROLES[i-3],"prompt_sha256":"a"*64} if STAGES[i]=="learning.infer" else {}}
def end(i):return {"type":"end","index":i,"value":{"synthetic":True}}

class IntegrationProtocolTests(unittest.TestCase):
    def test_exact_twelve_stages(self):
        a=Recorder();p=Protocol(a,{"synthetic":True})
        for i in range(len(STAGES)):
            self.assertEqual(p.accept(begin(i)),{"ok":True,"index":i})
            self.assertEqual(p.accept(end(i)),{"ok":True,"index":i})
        self.assertEqual(len(a.records),24)
        self.assertEqual(p.complete(),{"synthetic":True})
        with self.assertRaises(ValueError):p.accept(end(11))
    def test_stress_reject_1000_invalid_frames_without_audit(self):
        a=Recorder();p=Protocol(a,{})
        for i in range(1000):
            with self.assertRaises(ValueError):p.accept({**begin(0),"index":i+1})
        self.assertEqual(a.records,[])
    def test_wrong_role_replay_and_incomplete(self):
        a=Recorder();p=Protocol(a,{})
        for i in range(3):p.accept(begin(i));p.accept(end(i))
        bad=begin(3);bad["details"]["role"]="Inspector"
        with self.assertRaises(ValueError):p.accept(bad)
        p.accept(begin(3))
        with self.assertRaises(ValueError):p.accept(begin(3))
        with self.assertRaises(ValueError):p.complete()
    def test_lost_retention_ack_blocks_worker_progress(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);ledger=root/"ledger";ledger.mkdir(mode=0o700);export=root/"export";export.mkdir(mode=0o700)
            with retention_lab(root/"receiver") as (config,store,receiver):
                a=AuditSession(ledger,export,config)
                try:
                    p=Protocol(a,{})
                    p.accept(begin(0));receiver.kill();receiver.wait(timeout=10)
                    with self.assertRaises(AuditUnavailable):p.accept(end(0))
                    self.assertEqual(p.index,0)
                    with self.assertRaises(ValueError):p.accept(begin(1))
                finally:a.abort()
