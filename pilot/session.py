"""Mandatory retained audit for every role in the supervised three-task pilot."""
import contextlib,io,json,os,re,subprocess,sys,tempfile
from pathlib import Path
from .audit_client import AuditSession
from .infer import run as infer,exact_pairs
from .run import run
from .team import execute,ROLES
from .retention_lab import retention_lab

def main(pid):
    if not re.fullmatch(r"[1-9][0-9]{0,9}",pid) or int(pid)<=1:raise ValueError("invalid namespace PID")
    evidence=Path(os.environ["G_PILOT_EVIDENCE_DIR"])
    evidence.mkdir(mode=0o700)
    receiver_root=evidence.with_name(evidence.name+"-receiver")
    with retention_lab(receiver_root) as (config,store,receiver),tempfile.TemporaryDirectory(prefix="g-audited-team-") as work:
        root=Path(work);ledger=root/"audit";ledger.mkdir(mode=0o700)
        audit=AuditSession(ledger,evidence,config)
        def request_model(task,attempt,data):
            def call():
                p=subprocess.run(["sudo","-n","nsenter","-t",pid,"-n","--","setpriv","--reuid",str(os.getuid()),"--regid",str(os.getgid()),"--init-groups","--","env","-i","PATH=/usr/bin:/bin","LANG=C.UTF-8","/usr/bin/python3","-m","pilot.infer","--worker"],input=json.dumps(data).encode(),stdout=subprocess.PIPE,check=True,timeout=110)
                if len(p.stdout)>65536:raise ValueError("model response too large")
                return json.loads(p.stdout,object_pairs_hook=exact_pairs)
            return audit.invoke("model.infer",{"task":task,"actor":ROLES[task],"attempt":attempt,"request":data},call)
        output=io.StringIO()
        def develop():
            with contextlib.redirect_stdout(output):
                receipts=execute(root/"team",lambda task,path:infer(path,task,request_model),lambda path,task:run(path,task,audit),emit=print,perform=audit.invoke)
            return {"verifiedOutput":output.getvalue(),"receipts":receipts}
        try:
            result=audit.invoke("pilot.team",{"tasks":list(ROLES),"roles":list(ROLES.values())+["inspector"],"authority":False},develop)
            state=audit.finish()
            latest=json.loads(sorted(store.glob("checkpoint-*.json"))[-1].read_text())
            assert latest["sequence"]==state["sequence"] and latest["head"]==state["head"]
            print("PILOT_RETENTION_OK sequence="+str(state["sequence"])+" signed_receipts=true separate_process=true local_test_only=true",flush=True)
            print(result["verifiedOutput"],end="",flush=True)
            print("PILOT_AUDIT_OK sequence="+str(state["sequence"])+" head="+state["head"]+" copies=4",flush=True)
        finally:
            if not audit.closed:audit.abort()
if __name__=="__main__":main(*sys.argv[1:])
