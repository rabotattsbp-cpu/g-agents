import json,shutil,subprocess,tempfile,unittest
from pathlib import Path
from .audit_client import AuditSession,AuditUnavailable
from .retention_lab import retention_lab,openssl

class RetentionTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.local=self.root/"local";self.local.mkdir(mode=0o700)
        self.export=self.root/"export";self.export.mkdir(mode=0o700)
        self.config,self.store,self.receiver=self.enterContext(retention_lab(self.root/"receiver"))
    def start(self):
        a=AuditSession(self.local,self.export,self.config)
        self.addCleanup(lambda:a.abort() if not a.closed else None)
        return a
    def latest(self):
        return json.loads(sorted(self.store.glob("checkpoint-*.json"))[-1].read_text())
    def stop_receiver(self):
        self.receiver.kill();self.receiver.wait(timeout=10)
    def test_writer_crash_and_all_four_local_copies_lost_before_export(self):
        a=self.start()
        def execute():
            self.assertEqual(self.latest()["sequence"],1)
            self.assertEqual(self.latest()["records"][-1]["kind"],"REQUEST")
            return {"synthetic":True}
        a.invoke("model.infer",{},execute)
        a.abort()
        shutil.rmtree(self.local)
        self.assertEqual(list(self.export.iterdir()),[])
        self.assertEqual(self.latest()["sequence"],2)
        self.assertEqual(self.latest()["records"][-1]["kind"],"RESULT")
        self.stop_receiver()
        # Verify the retained chain after both processes stop, without the local stores.
        script="import {openRetention} from './audit/retention.mjs';const s=await openRetention(process.argv[1]);if(s.latest().sequence!==2)process.exit(1);"
        subprocess.run(["node","--input-type=module","-e",script,str(self.store)],check=True,timeout=15)
    def test_receiver_offline_blocks_action(self):
        a=self.start();self.stop_receiver()
        with self.assertRaises(AuditUnavailable):a.invoke("model.infer",{},lambda:self.fail("executed without receipt"))
        self.assertEqual(self.latest()["sequence"],0)
    def test_lost_result_acknowledgement_preserves_request(self):
        a=self.start()
        def execute():
            self.assertEqual(self.latest()["sequence"],1)
            self.stop_receiver()
            return {"synthetic":True}
        with self.assertRaises(AuditUnavailable):a.invoke("sandbox.run",{},execute)
        self.assertEqual(self.latest()["sequence"],1)
        with self.assertRaises(AuditUnavailable):a.invoke("sandbox.run",{},lambda:self.fail("continued after lost receipt"))
    def test_wrong_pinned_receiver_key_refused(self):
        wrong=self.root/"wrong.key";pub=self.root/"wrong.pub"
        openssl("genpkey","-algorithm","ED25519","-out",wrong)
        openssl("pkey","-in",wrong,"-pubout","-out",pub)
        c=json.loads(self.config.read_text());c["receiptPublicKey"]=str(pub);self.config.write_text(json.dumps(c))
        with self.assertRaises(AuditUnavailable):self.start()
    def test_wrong_client_certificate_refused(self):
        c=json.loads(self.config.read_text())
        c["cert"]=str(self.root/"receiver"/"server.crt");c["key"]=str(self.root/"receiver"/"server.key")
        self.config.write_text(json.dumps(c))
        with self.assertRaises(AuditUnavailable):self.start()
        self.assertEqual(list(self.store.iterdir()),[])
