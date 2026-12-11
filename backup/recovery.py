"""Experimental offline restoration into a new private workspace only.
This module does not run restored programs or promote a recovery into production.
"""
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
import zipfile
from .core import MAX_BYTES, command, git, require, sha, verify_backup

def restore_backup(archive, verification_key, recovery_root, *, expected_ref,
                   expected_commit, expected_archive_sha256):
    require(isinstance(expected_archive_sha256,str) and re.fullmatch(r"[0-9a-f]{64}",expected_archive_sha256),"trusted archive SHA-256 required")
    root=Path(recovery_root)
    st=root.lstat()
    require(stat.S_ISDIR(st.st_mode) and not st.st_mode & 0o077,"private recovery directory required")
    root=root.resolve()
    # Copy to a private snapshot first: verified bytes are exactly the bytes restored.
    with tempfile.TemporaryDirectory(dir=root,prefix="verify-") as work:
        snapshot=Path(work)/"snapshot.zip"
        fd=os.open(archive,os.O_RDONLY|os.O_NOFOLLOW)
        with os.fdopen(fd,"rb") as src, snapshot.open("xb") as dst:
            info=os.fstat(src.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_size<=2*MAX_BYTES+1024*1024,"invalid archive file")
            total=0
            while chunk:=src.read(1024*1024):
                total+=len(chunk)
                require(total<=2*MAX_BYTES+1024*1024,"archive exceeds safety bound")
                dst.write(chunk)
        require(sha(snapshot)==expected_archive_sha256,"archive SHA-256 mismatch")
        manifest=verify_backup(snapshot,verification_key,expected_ref=expected_ref,expected_commit=expected_commit)
        bundle=Path(work)/"history.bundle"
        with zipfile.ZipFile(snapshot) as z, z.open("history.bundle") as src, bundle.open("xb") as dst:
            shutil.copyfileobj(src,dst,1024*1024)
        require(sha(bundle)==manifest["files"]["history.bundle"]["sha256"],"bundle digest mismatch")
        # Never checkout into an existing directory, never write to the source repo.
        dest=Path(tempfile.mkdtemp(dir=root,prefix="recovered-"))
        try:
            command("git","init","--template=",str(dest))
            git(dest,"-c","protocol.allow=never","-c","protocol.file.allow=always","-c","core.hooksPath=/dev/null","fetch","--no-tags",str(bundle),expected_ref+":"+expected_ref)
            git(dest,"fsck","--full","--strict")
            require(git(dest,"rev-parse",expected_ref).decode().strip()==expected_commit,"restored commit mismatch")
            tree=git(dest,"ls-tree","-r","-z",expected_commit)
            for item in tree.split(b"\0"):
                if not item:
                    continue
                metadata,path=item.split(b"\t",1)
                require(metadata.split()[0] in (b"100644",b"100755") and path!=b".gitmodules","unsupported symlink or submodule")
            git(dest,"symbolic-ref","HEAD",expected_ref)
            git(dest,"-c","core.hooksPath=/dev/null","reset","--hard",expected_commit)
            require(git(dest,"rev-parse","HEAD").decode().strip()==expected_commit and not git(dest,"status","--porcelain","--untracked-files=all"),"restored worktree mismatch")
            require(not git(dest,"remote").strip(),"unexpected remote")
            return dest
        except BaseException:
            shutil.rmtree(dest)
            raise
