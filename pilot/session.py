"""All pilot model calls and gateway actions require G Audit acknowledgements."""
import contextlib,io,json,os,subprocess,sys,tempfile
from pathlib import Path
from .audit_client import AuditSession
from .infer import run as infer
from .run import run

def main(pid):
    evidence=Path(os.environ['G_PILOT_EVIDENCE_DIR'])
    evidence.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(prefix="g-audited-pilot-") as work:
        root=Path(work);ledger=root/"audit";ledger.mkdir(mode=0o700)
        audit=AuditSession(ledger,evidence)
        proposal=root/"proposal.json"
        def request_model(data):
            def call():
                p=subprocess.run(["sudo","-n","nsenter","-t",str(pid),"-n","--","setpriv","--reuid",str(os.getuid()),"--regid",str(os.getgid()),"--init-groups","--","env","-i","PATH=/usr/bin:/bin","LANG=C.UTF-8","/usr/bin/python3","-m","pilot.infer","--worker"],input=json.dumps(data).encode(),stdout=subprocess.PIPE,check=True,timeout=110)
                if len(p.stdout)>65536:raise ValueError("model response too large")
                return json.loads(p.stdout)
            return audit.invoke("model.infer",data,call)
        try:
            infer(proposal,request_model)
            subprocess.run(["docker","rm","-f","g-pilot-model"],check=True,stdout=subprocess.DEVNULL)
            output=io.StringIO()
            def develop():
                with contextlib.redirect_stdout(output):
                    run(proposal,audit)
                return {"verifiedOutput":output.getvalue()}
            audit.invoke("pilot.development",{"task":"calendar-search"},develop)
            state=audit.finish()
            print(output.getvalue(),end="",flush=True)
            print("PILOT_AUDIT_OK sequence="+str(state["sequence"])+" head="+state["head"]+" copies=4",flush=True)
        finally:
            if not audit.closed:audit.abort()
if __name__=="__main__":main(int(sys.argv[1]))
