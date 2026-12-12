"""Experimental trusted controller. Never expose this process, its database,
Docker socket, or configuration to agent code. Transport authentication is
an external prerequisite: actor comes from trusted session, not request JSON.
"""
from dataclasses import dataclass
from pathlib import Path
import hashlib
import json
import re
import sqlite3
import time
import stat
import shutil
import tempfile
from sandbox.core import run_task, checked_tree, IMAGE_PATTERN

ID=re.compile(r"[a-zA-Z0-9_-]{1,80}")
def need(ok,msg):
    if not ok: raise PermissionError(msg)
def digest_tree(path):
    root=checked_tree(path)
    h=hashlib.sha256()
    for p in sorted(root.rglob("*")):
        name=p.relative_to(root).as_posix().encode()
        h.update(len(name).to_bytes(4,"big")+name)
        if p.is_file():
            h.update(b"F"+hashlib.sha256(p.read_bytes()).digest())
        else:h.update(b"D")
    return h.hexdigest()

@dataclass(frozen=True)
class Grant:
    task: str
    actor: str
    source: Path
    source_digest: str
    image_id: str
    argv: tuple
    expires: int
    timeout: int=20

class Gateway:
    def __init__(self, directory, grants, *, initialize=False):
        root=Path(directory)
        s=root.lstat()
        need(stat.S_ISDIR(s.st_mode) and not s.st_mode & 0o077,"private controller directory required")
        self.path=root/"gateway.sqlite"
        if initialize:
            import os
            fd=os.open(self.path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600);os.close(fd)
            with self.connect() as db:
                db.execute("CREATE TABLE operations (task TEXT PRIMARY KEY, actor TEXT NOT NULL, state TEXT NOT NULL)")
        s=self.path.lstat()
        need(stat.S_ISREG(s.st_mode) and s.st_nlink==1 and not s.st_mode & 0o077,"private controller database required")
        self.grants={}
        for g in grants:
            need(type(g) is Grant and ID.fullmatch(g.task) and ID.fullmatch(g.actor),"invalid grant")
            need(g.task not in self.grants and IMAGE_PATTERN.fullmatch(g.image_id),"duplicate task or invalid image")
            need(type(g.argv) is tuple and 1<=len(g.argv)<=32 and all(type(x) is str and 0<len(x)<=4096 and "\0" not in x for x in g.argv),"invalid approved command")
            need(type(g.timeout) is int and 1<=g.timeout<=60 and type(g.expires) is int,"invalid expiry or timeout")
            need(re.fullmatch(r"[a-f0-9]{64}",g.source_digest),"invalid source digest")
            self.grants[g.task]=g
    def connect(self):
        db=sqlite3.connect(self.path.resolve().as_uri()+"?mode=rw",uri=True,timeout=10)
        db.execute("PRAGMA synchronous=FULL")
        return db
    def execute(self, authenticated_actor, request):
        need(type(authenticated_actor) is str and ID.fullmatch(authenticated_actor),"authenticated actor required")
        need(type(request) is dict and set(request)=={"action","task"},"invalid request shape")
        need(request["action"]=="sandbox.run","action forbidden")
        task=request["task"]
        need(type(task) is str and ID.fullmatch(task),"invalid task")
        g=self.grants.get(task)
        need(g is not None and g.actor==authenticated_actor,"no matching grant")
        need(time.time()<g.expires,"grant expired")
        need(digest_tree(g.source)==g.source_digest,"approved source changed")
        # Commit consumption before executing. Crash leaves consumed task, no replay.
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            need(db.execute("SELECT 1 FROM operations WHERE task=?",(task,)).fetchone() is None,"task already consumed")
            need(time.time()<g.expires,"grant expired")
            db.execute("INSERT INTO operations VALUES(?,?,?)",(task,authenticated_actor,"started"))
        try:
            # Verify the exact private snapshot handed to Sandbox, not merely the earlier source.
            with tempfile.TemporaryDirectory(dir=self.path.parent,prefix="approved-") as work:
                snapshot=Path(work)/"input"
                shutil.copytree(g.source,snapshot,symlinks=True)
                need(digest_tree(snapshot)==g.source_digest,"approved snapshot changed")
                need(time.time()<g.expires,"grant expired before launch")
                result=run_task(snapshot,list(g.argv),image_id=g.image_id,approved=True,timeout=g.timeout)
            state="finished" if result["exit_code"]==0 and not result["timed_out"] else "failed"
        except BaseException:
            with self.connect() as db:db.execute("UPDATE operations SET state='failed' WHERE task=?",(task,))
            raise
        with self.connect() as db:
            db.execute("UPDATE operations SET state=? WHERE task=?",(state,task))
        return {"task":task,"state":state,"result":result}
