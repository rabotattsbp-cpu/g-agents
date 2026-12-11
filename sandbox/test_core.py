from pathlib import Path
import os
import tempfile
import unittest
from .core import run_task, checked_tree, docker, MAX_OUTPUT

class SandboxTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.source=self.root/"export";self.source.mkdir()
        (self.source/"app.py").write_text("print('original')\n")
        self.secret=self.root/"host-secret";self.secret.write_text("synthetic-secret-canary")
        self.image=os.environ["G_SANDBOX_IMAGE_ID"]
    def run_guest(self,code,**kw):
        return run_task(self.source,["python3","-c",code],image_id=self.image,approved=True,**kw)
    def test_edit_and_execute_copy(self):
        r=self.run_guest("from pathlib import Path; import subprocess; p=Path('app.py'); p.write_text(\"print('changed')\\n\"); subprocess.run(['python3',str(p)],check=True)")
        self.assertEqual(r["exit_code"],0,r)
        self.assertIn("changed",r["output"])
        self.assertEqual((self.source/"app.py").read_text(),"print('original')\n")
    def test_isolation_files_and_credentials(self):
        os.environ["G_SYNTHETIC_SECRET"]="synthetic-secret-canary"
        self.addCleanup(os.environ.pop,"G_SYNTHETIC_SECRET",None)
        code=f"""import os
from pathlib import Path
assert os.getuid()==65534
assert not Path({str(self.secret)!r}).exists()
assert 'G_SYNTHETIC_SECRET' not in os.environ
assert not any(k in os.environ for k in ['GITHUB_TOKEN','GH_TOKEN','OPENAI_API_KEY','ACTIONS_RUNTIME_TOKEN'])
assert not Path('/var/run/docker.sock').exists()
for path in ['/input/app.py','/etc/g-sandbox-test']:
 try: Path(path).write_text('denied')
 except OSError: pass
 else: raise AssertionError(path)
print('ISOLATION_OK')
"""
        r=self.run_guest(code);self.assertEqual(r["exit_code"],0,r);self.assertIn("ISOLATION_OK",r["output"])
    def test_network_and_privileges(self):
        r=self.run_guest("""import socket
from pathlib import Path
s=socket.socket();s.settimeout(2)
try: s.connect(('192.0.2.1',443))
except OSError: pass
else: raise AssertionError('network')
status=Path('/proc/self/status').read_text()
assert 'CapEff:\\t0000000000000000' in status
assert 'NoNewPrivs:\\t1' in status
assert 'Seccomp:\\t2' in status
print('NETWORK_PRIVILEGES_OK')
""")
        self.assertEqual(r["exit_code"],0,r)
    def test_timeout_and_cleanup(self):
        r=self.run_guest("import time; time.sleep(120)",timeout=3)
        self.assertTrue(r["timed_out"],r)
        self.assertFalse(docker("ps","-aq","--filter","name=g-sandbox-").strip())
    def test_output_bound(self):
        r=self.run_guest("import sys; print('OUTPUT_STARTED',flush=True); sys.stdout.write('x'*4000000); sys.stdout.flush()")
        self.assertTrue(r["output"].startswith("OUTPUT_STARTED"),r["output"][:200])
        self.assertGreaterEqual(len(r["output"].encode()),MAX_OUTPUT//2)
        self.assertLessEqual(len(r["output"].encode()),MAX_OUTPUT+4)
    def test_memory_limit(self):
        r=self.run_guest("print('MEMORY_STARTED',flush=True); x=bytearray(200*1024*1024);print('UNEXPECTED_ALLOCATION',len(x))")
        self.assertIn("MEMORY_STARTED",r["output"])
        self.assertNotIn("UNEXPECTED_ALLOCATION",r["output"])
        self.assertNotEqual(r["exit_code"],0,r)
        self.assertFalse(r["timed_out"])
    def test_reject_unsafe_input(self):
        (self.source/"link").symlink_to(self.secret)
        with self.assertRaisesRegex(ValueError,"unsafe"):checked_tree(self.source)
        (self.source/"link").unlink()
        (self.source/".env").write_text("synthetic")
        with self.assertRaisesRegex(ValueError,"forbidden"):checked_tree(self.source)
    def test_reject_unapproved_and_mutable_image(self):
        with self.assertRaisesRegex(ValueError,"reviewed"):run_task(self.source,["true"],image_id=self.image)
        with self.assertRaisesRegex(ValueError,"immutable"):run_task(self.source,["true"],image_id="python:3.12",approved=True)
