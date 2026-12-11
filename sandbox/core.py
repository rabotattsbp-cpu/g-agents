"""Experimental G Sandbox: run untrusted code only inside a dedicated disposable Linux runner.
The trusted controller must itself be inaccessible to agents.
No Git credentials, secrets, live source mounts, Docker socket or network in the guest.
"""
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import uuid

MAX_INPUT=32*1024*1024
MAX_FILES=2048
MAX_OUTPUT=1024*1024
IMAGE_PATTERN=re.compile(r"sha256:[0-9a-f]{64}")
def require(ok,msg):
    if not ok: raise ValueError(msg)

def checked_tree(root):
    root=Path(root)
    require(stat.S_ISDIR(root.lstat().st_mode),"real directory required")
    total=0;count=0
    for parent,dirs,files in os.walk(root,followlinks=False):
        for name in dirs+files:
            p=Path(parent)/name
            s=p.lstat()
            require(not name.startswith(".") and name.lower() not in {"secrets","credentials","id_rsa","id_ed25519","token","tokens"} and p.suffix.lower() not in {".pem",".key",".p12",".pfx"},"forbidden input name")
            require(stat.S_ISDIR(s.st_mode) or (stat.S_ISREG(s.st_mode) and s.st_nlink==1),"unsafe file type")
            count+=1
            if stat.S_ISREG(s.st_mode):total+=s.st_size
            require(count<=MAX_FILES and total<=MAX_INPUT,"input bound exceeded")
    return root

def docker(*args,timeout=30):
    return subprocess.run(["docker",*args],check=True,capture_output=True,timeout=timeout,env={"PATH":"/usr/bin:/bin","HOME":"/nonexistent","LANG":"C.UTF-8"}).stdout

def run_task(source,argv,*,image_id,approved=False,timeout=20):
    require(approved is True,"reviewed export required")
    require(isinstance(image_id,str) and IMAGE_PATTERN.fullmatch(image_id),"immutable local image ID required")
    require(isinstance(argv,list) and 1<=len(argv)<=32 and all(isinstance(x,str) and 0<len(x)<=4096 and "\0" not in x for x in argv),"invalid command")
    require(type(timeout) is int and 1<=timeout<=60,"invalid timeout")
    source=checked_tree(source)
    # This is a trusted staging root; never hand it to the agent host process.
    with tempfile.TemporaryDirectory(prefix="g-sandbox-") as work:
        staging=Path(work)/"input"
        shutil.copytree(source,staging,symlinks=True)
        checked_tree(staging)
        for p in [staging,*staging.rglob("*")]:
            p.chmod(0o555 if p.is_dir() else 0o444)
        name="g-sandbox-"+uuid.uuid4().hex
        # The input mount is read-only. Work lives in bounded tmpfs, not the host.
        # Entry command is controller-owned, arguments passed separately.
        config=["run","--name",name,"--pull=never","--network=none","--ipc=none",
                "--read-only","--cap-drop=ALL","--security-opt=no-new-privileges",
                "--user=65534:65534","--pids-limit=64","--memory=128m","--memory-swap=128m",
                "--cpus=0.5","--ulimit","nofile=128:128","--ulimit","core=0:0",
                "--log-driver=none","--tmpfs","/work:rw,noexec,nosuid,nodev,size=64m,mode=1777",
                "--tmpfs","/tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777",
                "--mount",f"type=bind,src={staging},dst=/input,readonly",
                "--workdir=/work","--env","HOME=/tmp","--env","PATH=/usr/local/bin:/usr/bin:/bin",
                "--entrypoint","/bin/sh",image_id,"-c",
                "mkdir /work/task && cp -R /input/. /work/task/ && chmod -R u+rwX /work/task && cd /work/task && exec \"$@\"", "g-sandbox",*argv]
        # Bound host-side output: use file with RLIMIT_FSIZE on the Docker CLI.
        import resource
        def limit():
            resource.setrlimit(resource.RLIMIT_FSIZE,(MAX_OUTPUT,MAX_OUTPUT))
        result=None
        log=Path(work)/"output"
        try:
            with log.open("wb") as out:
                p=subprocess.run(["docker",*config],stdout=out,stderr=subprocess.STDOUT,
                    timeout=timeout,env={"PATH":"/usr/bin:/bin","HOME":"/nonexistent","LANG":"C.UTF-8"},preexec_fn=limit)
            result={"exit_code":p.returncode,"timed_out":False,"output":log.read_bytes().decode("utf-8","replace")}
        except subprocess.TimeoutExpired:
            result={"exit_code":None,"timed_out":True,"output":log.read_bytes().decode("utf-8","replace") if log.exists() else ""}
        finally:
            # Do not silently leave a running container after any failure.
            existing=docker("ps","-aq","--filter","name=^/"+name+"$").decode().splitlines()
            if existing:docker("rm","-f",name)
            require(not docker("ps","-aq","--filter","name=^/"+name+"$").strip(),"sandbox cleanup failed")
        return result
