from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from .core import create_backup, git, sha
from .recovery import restore_backup

class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.repo=self.root/"source"
        self.repo.mkdir()
        self.out=self.root/"recovery";self.out.mkdir(mode=0o700)
        self.ref="refs/heads/main"
        git(self.repo,"init","-b","main")
        git(self.repo,"config","user.name","Synthetic Test")
        git(self.repo,"config","user.email","test@example.invalid")
        self.private=self.root/"key.pem";self.public=self.root/"pub.pem"
        subprocess.run(["openssl","genpkey","-algorithm","ED25519","-out",str(self.private)],check=True,capture_output=True)
        subprocess.run(["openssl","pkey","-in",str(self.private),"-pubout","-out",str(self.public)],check=True,capture_output=True)
        self.commit=self.save("first")
        self.commit=self.save("second")
        self.archive=self.root/"backup.zip"
    def save(self,content):
        (self.repo/"app.txt").write_text(content)
        git(self.repo,"add",".")
        git(self.repo,"commit","-m",content)
        return git(self.repo,"rev-parse","HEAD").decode().strip()
    def backup(self):
        return create_backup(self.repo,self.ref,self.commit,self.archive,self.private,self.public,approved=True)["sha256"]
    def restore(self,digest,**overrides):
        args={"expected_ref":self.ref,"expected_commit":self.commit,"expected_archive_sha256":digest}
        args.update(overrides)
        return restore_backup(self.archive,self.public,self.out,**args)
    def test_recovery_after_original_loss_and_existing_destination_preserved(self):
        digest=self.backup()
        shutil.rmtree(self.repo)
        protected=self.out/"existing";protected.mkdir();(protected/"keep").write_text("unchanged")
        a=self.restore(digest);b=self.restore(digest)
        self.assertNotEqual(a,b)
        self.assertEqual((a/"app.txt").read_text(),"second")
        self.assertEqual(git(a,"rev-list","--count","HEAD").strip(),b"2")
        self.assertEqual((protected/"keep").read_text(),"unchanged")
        self.assertEqual(sha(self.archive),digest)
    def test_corrupted_archive_refused_without_destination(self):
        digest=self.backup()
        with self.archive.open("ab") as f:f.write(b"tamper")
        with self.assertRaisesRegex(ValueError,"SHA-256"):self.restore(digest)
        self.assertEqual(list(self.out.iterdir()),[])
    def test_stale_signed_archive_refused(self):
        digest=self.backup()
        self.commit=self.save("third")
        with self.assertRaisesRegex(ValueError,"rollback"):self.restore(digest)
        self.assertEqual(list(self.out.iterdir()),[])
    def test_unsafe_tree_refused(self):
        (self.repo/"link").symlink_to("/etc/passwd")
        self.commit=self.save("with-symlink")
        digest=self.backup()
        with self.assertRaisesRegex(ValueError,"symlink"):self.restore(digest)
        self.assertEqual(list(self.out.iterdir()),[])
    def test_missing_and_untrusted_archive_path(self):
        with self.assertRaises(FileNotFoundError):self.restore("0"*64)
        digest=self.backup()
        original=self.root/"original.zip";self.archive.rename(original)
        self.archive.symlink_to(original)
        with self.assertRaises(OSError):self.restore(digest)
        self.assertEqual(list(self.out.iterdir()),[])
