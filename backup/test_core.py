import json
from pathlib import Path
import subprocess
import tempfile
import unittest
import zipfile
from backup.core import create_backup, verify_backup, git

class BackupTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.repo=self.root/"source"
        self.repo.mkdir()
        git(self.repo,"init","-b","main")
        git(self.repo,"config","user.name","Synthetic Test")
        git(self.repo,"config","user.email","test@example.invalid")
        self.ref="refs/heads/main"
        self.private=self.root/"key.pem"
        self.public=self.root/"pub.pem"
        subprocess.run(["openssl","genpkey","-algorithm","ED25519","-out",str(self.private)],check=True,capture_output=True)
        subprocess.run(["openssl","pkey","-in",str(self.private),"-pubout","-out",str(self.public)],check=True,capture_output=True)
        self.commit=self.save("first")
        self.commit=self.save("second")
        self.zip=self.root/"backup.zip"
    def save(self,text):
        (self.repo/"app.txt").write_text(text)
        git(self.repo,"add","app.txt")
        git(self.repo,"commit","-m",text)
        return git(self.repo,"rev-parse","HEAD").decode().strip()
    def backup(self):
        return create_backup(self.repo,self.ref,self.commit,self.zip,self.private,self.public,approved=True)
    def verify(self, path=None, commit=None, key=None):
        return verify_backup(path or self.zip,key or self.public,expected_ref=self.ref,expected_commit=commit or self.commit)
    def mutate(self,name,data):
        p=self.root/"modified.zip"
        with zipfile.ZipFile(self.zip) as src, zipfile.ZipFile(p,"w") as dst:
            for n in src.namelist():
                dst.writestr(n,data if n==name else src.read(n))
        return p
    def test_offline_restoration_after_source_removal(self):
        self.backup()
        import shutil
        shutil.rmtree(self.repo)
        m=self.verify()
        self.assertEqual(m["commit"],self.commit)
        with zipfile.ZipFile(self.zip) as z:
            bundle=self.root/"restored.bundle"
            bundle.write_bytes(z.read("history.bundle"))
        target=self.root/"restored"
        subprocess.run(["git","clone","-b","main",str(bundle),str(target)],check=True,capture_output=True)
        self.assertEqual((target/"app.txt").read_text(),"second")
        self.assertEqual(git(target,"rev-list","--count","HEAD").strip(),b"2")
    def test_modified_payload(self):
        self.backup()
        with self.assertRaisesRegex(ValueError,"integrity"):
            self.verify(self.mutate("source.tar",b"modified"))
    def test_modified_manifest(self):
        self.backup()
        with self.assertRaises(subprocess.CalledProcessError):
            self.verify(self.mutate("manifest.json",b"{}"))
    def test_wrong_trusted_commit(self):
        self.backup()
        with self.assertRaisesRegex(ValueError,"rollback"):
            self.verify(commit="0"*40)
    def test_wrong_key(self):
        self.backup()
        other=self.root/"other.pem";pub=self.root/"other.pub"
        subprocess.run(["openssl","genpkey","-algorithm","ED25519","-out",str(other)],check=True,capture_output=True)
        subprocess.run(["openssl","pkey","-in",str(other),"-pubout","-out",str(pub)],check=True,capture_output=True)
        with self.assertRaises(subprocess.CalledProcessError):
            self.verify(key=pub)
    def test_unexpected_member(self):
        self.backup()
        with zipfile.ZipFile(self.zip,"a") as z:
            z.writestr("../escape",b"no")
        with self.assertRaisesRegex(ValueError,"members"):
            self.verify()
        self.assertFalse((self.root/"escape").exists())
    def test_no_overwrite(self):
        self.backup()
        old=self.zip.read_bytes()
        with self.assertRaisesRegex(ValueError,"new ZIP"):
            self.backup()
        self.assertEqual(self.zip.read_bytes(),old)
    def test_changed_ref_and_unapproved_history(self):
        self.save("third")
        with self.assertRaisesRegex(ValueError,"source ref changed"):
            self.backup()
        with self.assertRaisesRegex(ValueError,"approval"):
            create_backup(self.repo,self.ref,self.commit,self.zip,self.private,self.public)
        self.assertFalse(self.zip.exists())
    def test_output_inside_source_denied(self):
        with self.assertRaisesRegex(ValueError,"outside source"):
            create_backup(self.repo,self.ref,self.commit,self.repo/"backup.zip",self.private,self.public,approved=True)

if __name__=="__main__":
    unittest.main()
