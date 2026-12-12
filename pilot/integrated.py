"""Trusted bounded IPC for the existing Memory/Experience and offline model runner.
No model can send frames; only the fixed host-side Node script can. No production trust domain.
"""
import json,os,re,selectors,subprocess,time
from pathlib import Path
from .audit_client import AuditSession,digest
from .infer import exact_pairs

STAGES=("memory.import","memory.restore","memory.views")+("learning.infer",)*8+("learning.result",)
MODEL_ROLES=("Developer",)*4+("Director",)*2+("Inspector",)*2

class Protocol:
    def __init__(self,audit,identity):
        self.audit=audit
        self.identity=identity
        self.index=0
        self.pending=None
        self.result=None
    def accept(self,frame):
        if type(frame) is not dict or self.index>=len(STAGES):raise ValueError("unexpected integration frame")
        if type(frame.get("index")) is not int or frame["index"]!=self.index:raise ValueError("integration sequence mismatch")
        action=STAGES[self.index]
        if self.pending is None:
            if set(frame)!={"type","index","action","details"} or frame["type"]!="begin" or frame["action"]!=action:raise ValueError("integration begin mismatch")
            details=frame["details"]
            if action=="learning.infer":
                if type(details) is not dict or set(details)!={"role","prompt_sha256"} or details["role"]!=MODEL_ROLES[self.index-3] or type(details["prompt_sha256"]) is not str or re.fullmatch(r"[a-f0-9]{64}",details["prompt_sha256"]) is None:raise ValueError("invalid inference scope")
            elif details!={}:raise ValueError("unexpected stage details")
            self.pending=self.audit.append("REQUEST",{"action":action,"details":{"identity":self.identity,"index":self.index,**details}})
        else:
            if set(frame)!={"type","index","value"} or frame["type"]!="end":raise ValueError("integration end mismatch")
            value=frame["value"]
            if type(value) is not dict:raise ValueError("invalid integration result")
            self.audit.append("RESULT",{"request":self.pending,"result":value})
            if action=="learning.result":self.result=value
            self.index+=1
            self.pending=None
        return {"ok":True,"index":frame["index"]}
    def complete(self):
        if self.index!=len(STAGES) or self.pending is not None or self.result is None:raise ValueError("incomplete integration")
        return self.result

def run_integrated(pid,audit,identity,receipts):
    if type(audit) is not AuditSession or not audit.require_retention or audit.failed or audit.closed:raise PermissionError("active retained audit required")
    root=Path(__file__).resolve().parents[1]
    node=Path(subprocess.check_output(["which","node"],text=True).strip()).resolve()
    p=subprocess.Popen(["sudo","-n","nsenter","-t",pid,"-n","--","setpriv","--reuid",str(os.getuid()),"--regid",str(os.getgid()),"--init-groups","--","env","-i","PATH=/usr/bin:/bin","LANG=C.UTF-8",str(node),str(root/"pilot"/"integrated.mjs")],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=None,bufsize=0)
    protocol=Protocol(audit,identity)
    def send(value):
        raw=json.dumps(value,separators=(",",":"),allow_nan=False).encode()+b"\n"
        if len(raw)>32768:raise ValueError("integration input limit")
        p.stdin.write(raw);p.stdin.flush()
    try:
        send({"identity":identity,"receipts":receipts,"authority":False,"releaseAllowed":False})
        deadline=time.monotonic()+540
        buf=bytearray()
        with selectors.DefaultSelector() as sel:
            sel.register(p.stdout,selectors.EVENT_READ)
            while protocol.index<len(STAGES):
                remaining=min(75,deadline-time.monotonic())
                if remaining<=0 or not sel.select(remaining):raise TimeoutError("integration frame timeout")
                chunk=os.read(p.stdout.fileno(),4096)
                if not chunk:raise RuntimeError("integration worker disconnected")
                buf.extend(chunk)
                if len(buf)>32768:raise ValueError("integration frame limit")
                while b"\n" in buf:
                    line,_,tail=buf.partition(b"\n");buf=bytearray(tail)
                    frame=json.loads(line,object_pairs_hook=exact_pairs)
                    send(protocol.accept(frame))
            if buf:raise ValueError("unexpected trailing integration output")
            p.stdin.close()
            if p.wait(timeout=15)!=0 or p.stdout.read(1):raise RuntimeError("integration worker failed or emitted extra output")
        return protocol.complete()
    finally:
        if p.poll() is None:p.kill();p.wait(timeout=15)
        for f in (p.stdin,p.stdout):
            if f and not f.closed:f.close()
