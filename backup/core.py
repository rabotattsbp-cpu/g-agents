"""Experimental offline backup of one explicitly approved Git branch.
No network, credential discovery, deployment or write to the source repository.
Run only in a trusted backup service, not in an agent's workspace.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

FILES = {"history.bundle", "source.tar", "manifest.json", "manifest.sig"}
MAX_BYTES = 512 * 1024 * 1024
HEX = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
def require(ok, message):
    if not ok:
        raise ValueError(message)

def command(*args):
    env = {k:v for k,v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT="0")
    return subprocess.check_output(args, env=env, stderr=subprocess.PIPE, timeout=120)

def git(repo, *args):
    return command("git", "-C", str(repo), *args)

def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024*1024), b""):
            h.update(chunk)
    return h.hexdigest()

def canonical(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()

def outside(path, root):
    return not path.resolve().is_relative_to(root.resolve())

def sync(path):
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def validate_ref(ref, commit):
    require(isinstance(ref,str) and ref.startswith("refs/heads/"), "explicit branch required")
    command("git", "check-ref-format", ref)
    require(isinstance(commit,str) and HEX.fullmatch(commit), "exact commit required")

def check_bundle(bundle, ref, commit):
    require(command("git","bundle","list-heads",str(bundle)).decode().splitlines() == [commit+" "+ref], "unexpected bundle refs")
    with tempfile.TemporaryDirectory() as work:
        clone = Path(work)/"repo"
        command("git","init","--bare",str(clone))
        git(clone,"bundle","verify",str(bundle))
        git(clone,"-c","protocol.file.allow=always","fetch","--no-tags",str(bundle),ref+":"+ref)
        require(git(clone,"rev-parse",ref).decode().strip()==commit,"restored commit mismatch")
        git(clone,"fsck","--full","--strict")
        return git(clone,"archive","--format=tar",commit)

def create_backup(repo, ref, commit, output, signing_key, verification_key, *, approved=False):
    require(approved is True, "explicit approval of branch and its complete history required")
    validate_ref(ref,commit)
    repo=Path(repo).resolve()
    output=Path(output).absolute()
    signing_key=Path(signing_key).resolve()
    verification_key=Path(verification_key).resolve()
    gitdir=Path(git(repo,"rev-parse","--absolute-git-dir").decode().strip()).resolve()
    root=repo if git(repo,"rev-parse","--is-bare-repository").decode().strip()=="true" else Path(git(repo,"rev-parse","--show-toplevel").decode().strip())
    for p in (output,signing_key,verification_key):
        require(outside(p,root) and outside(p,gitdir),"backup and keys must be outside source")
    require(output.suffix==".zip" and not output.exists() and not output.is_symlink(),"new ZIP path required")
    require(git(repo,"rev-parse",ref).decode().strip()==commit,"source ref changed")
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        tmp=Path(tmp)
        bundle=tmp/"history.bundle"
        git(repo,"bundle","create",str(bundle),ref)
        require(bundle.stat().st_size<=MAX_BYTES,"bundle exceeds safety bound")
        restored=check_bundle(bundle,ref,commit)
        require(len(restored)<=MAX_BYTES,"source exceeds safety bound")
        (tmp/"source.tar").write_bytes(restored)
        manifest={"format":"g-backup-0.1","ref":ref,"commit":commit,"files":{n:{"sha256":sha(tmp/n),"bytes":(tmp/n).stat().st_size} for n in ("history.bundle","source.tar")}}
        (tmp/"manifest.json").write_bytes(canonical(manifest))
        command("openssl","pkeyutl","-sign","-rawin","-inkey",str(signing_key),"-in",str(tmp/"manifest.json"),"-out",str(tmp/"manifest.sig"))
        archive=tmp/"candidate.zip"
        with zipfile.ZipFile(archive,"w",compression=zipfile.ZIP_DEFLATED) as z:
            for n in sorted(FILES):
                z.write(tmp/n,n)
        verify_backup(archive,verification_key,expected_ref=ref,expected_commit=commit)
        require(git(repo,"rev-parse",ref).decode().strip()==commit,"source ref changed during backup")
        sync(archive)
        os.link(archive,output)  # atomic publication; never overwrite existing archive
        sync(output.parent)
    return {"commit":commit,"sha256":sha(output)}

def verify_backup(archive, verification_key, *, expected_ref, expected_commit):
    validate_ref(expected_ref,expected_commit)
    with tempfile.TemporaryDirectory() as tmp:
        tmp=Path(tmp)
        with zipfile.ZipFile(archive) as z:
            infos=z.infolist()
            require(len(infos)==len(FILES) and {i.filename for i in infos}==FILES,"unexpected archive members")
            require(sum(i.file_size for i in infos)<=2*MAX_BYTES+65536,"archive exceeds safety bound")
            for i in infos:
                limit=65536 if i.filename.startswith("manifest.") else MAX_BYTES
                require(0<=i.file_size<=limit and not i.is_dir(),"invalid member size")
                # Fixed names only; never extract using archive-supplied paths.
                with z.open(i) as src, open(tmp/i.filename,"xb") as dst:
                    remaining=limit
                    while chunk:=src.read(1024*1024):
                        remaining-=len(chunk)
                        require(remaining>=0,"member exceeds bound")
                        dst.write(chunk)
        command("openssl","pkeyutl","-verify","-rawin","-pubin","-inkey",str(verification_key),"-in",str(tmp/"manifest.json"),"-sigfile",str(tmp/"manifest.sig"))
        raw=(tmp/"manifest.json").read_bytes()
        m=json.loads(raw)
        require(raw==canonical(m) and set(m)=={"format","ref","commit","files"} and m["format"]=="g-backup-0.1","invalid manifest")
        require(m["ref"]==expected_ref and m["commit"]==expected_commit,"backup rollback or wrong target")
        require(set(m["files"])=={"history.bundle","source.tar"},"invalid manifest members")
        for n in m["files"]:
            require(m["files"][n]=={"sha256":sha(tmp/n),"bytes":(tmp/n).stat().st_size},"payload integrity mismatch")
        restored=check_bundle(tmp/"history.bundle",expected_ref,expected_commit)
        require(hashlib.sha256(restored).hexdigest()==sha(tmp/"source.tar"),"source and history differ")
        return m
