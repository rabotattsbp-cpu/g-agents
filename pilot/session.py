"""Mandatory retained audit for every role in the supervised three-task pilot."""
import contextlib,io,json,os,re,subprocess,sys,tempfile
from pathlib import Path
from .audit_client import AuditSession
from .infer import run as infer,exact_pairs
from .run import run
from .team import execute,ROLES
from .retention_lab import retention_lab
from .integrated import run_integrated
from .planner import plan,parse_plan
from . import multi_term,self_correction
from .team import read_proposal,digest as proposal_digest
from .audit_client import digest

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
            actor="director_adviser" if task=="planning" else ROLES["combined"] if task in ("multi_term","multi_term_repair") else ROLES[task]
            return audit.invoke("model.infer",{"task":task,"actor":actor,"attempt":attempt,"request":data},call)
        output=io.StringIO()
        def develop():
            with contextlib.redirect_stdout(output):
                # Explicit synthetic priority; planning changes order, not the approved scope.
                priority="time_search"
                proposed=audit.invoke("team.plan",{"priority":priority,"tasks":list(ROLES),"authority":False},lambda:plan(request_model,priority))
                accepted=parse_plan(json.dumps(proposed),priority)
                receipts=execute(root/"team",lambda task,path:infer(path,task,request_model),lambda path,task:run(path,task,audit),emit=print,perform=audit.invoke,order=accepted["order"])
                base=read_proposal(root/"team"/"combined.json","combined")
                dependency=receipts["combined"]
                assert proposal_digest(base)==dependency["proposal_sha256"]
                path=root/"multi-term.json"
                proposed=audit.invoke("team.diagnose",{"actor":ROLES["combined"],"dependency":dependency["candidate_sha256"],"task":"multi_term"},lambda:multi_term.propose(path,base,request_model))
                assert proposed["base"]==base
                def review_complex(file,proposal):
                    def check():
                        receipt=run(file,"multi_term",audit)
                        assert receipt["task"]=="multi_term" and receipt["actor"]==ROLES["combined"] and receipt["reviewer"]=="inspector"
                        assert receipt["checks"]==multi_term.CHECKS and receipt["review_checks"]==multi_term.REVIEW_CHECKS and receipt["original_unchanged"] is True and receipt["archive_unchanged"] is True
                        assert receipt["proposal_sha256"]==proposal_digest(proposal)
                        assert json.loads(file.read_text(),object_pairs_hook=exact_pairs)==proposal
                        return receipt
                    return audit.invoke("team.review",{"task":"multi_term","actor":ROLES["combined"],"reviewer":"inspector","proposal_sha256":proposal_digest(proposal)},check)
                def correct(previous,observation,origin):
                    if audit.failed or audit.closed:raise PermissionError("repair requires active retained audit")
                    target=root/"multi-term-repaired.json"
                    corrected=audit.invoke("team.repair",{"origin":origin,"previous":proposal_digest(previous),"observation":observation},lambda:self_correction.repair(target,previous,observation,request_model))
                    assert corrected["base"]==base
                    receipt=review_complex(target,corrected)
                    return {"origin":origin,"failed":observation,"receipt":receipt,"authority":False,"releaseAllowed":False}
                try:
                    complex_receipt=review_complex(path,proposed)
                except self_correction.RepairableFailure as failure:
                    correction=correct(proposed,failure.observation,"live_model_failure")
                    complex_receipt=correction["receipt"]
                else:
                    # Explicitly injected fault, not a naturally occurring model mistake.
                    seed={"base":base,"plan":{**proposed["plan"],"match":"any"}}
                    assert seed!=proposed
                    seed_path=root/"multi-term-seeded.json"
                    def write_seed():
                        with seed_path.open("x",encoding="utf-8") as f:json.dump(seed,f,ensure_ascii=False)
                        return {"proposal_sha256":proposal_digest(seed),"synthetic":True}
                    audit.invoke("team.repair_fixture",{"prior":complex_receipt["candidate_sha256"],"synthetic":True},write_seed)
                    try:review_complex(seed_path,seed)
                    except self_correction.RepairableFailure as failure:
                        assert failure.observation["probe"]=="missing_term"
                        correction=correct(seed,failure.observation,"injected_regression")
                    else:raise AssertionError("fault fixture unexpectedly passed")
                print("AC075_COMPLEX "+json.dumps(complex_receipt,sort_keys=True),flush=True)
                print("AC076_REPAIR "+json.dumps(correction,sort_keys=True),flush=True)
            return {"verifiedOutput":output.getvalue(),"receipts":receipts,"plan":accepted,"complex":complex_receipt,"correction":correction}
        try:
            result=audit.invoke("pilot.team",{"tasks":list(ROLES),"roles":list(ROLES.values())+["inspector"],"authority":False},develop)
            identity={"pilotSha":os.environ["EXPECTED_SHA"],"appSha":"c29c444caca815112b9a87504a1c8e2bcdd7e0e8","registrySha":"c6bfafc14c334b0c378c0487b4f626f03c64592f","modelManifest":"0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0","runId":int(os.environ["GITHUB_RUN_ID"]),"runAttempt":int(os.environ["GITHUB_RUN_ATTEMPT"])}
            receipts=list(result["receipts"].values())
            integration=audit.invoke("pilot.memory_learning",{"identity":identity,"receipts":receipts},lambda:run_integrated(pid,audit,identity,receipts))
            final={"identity":identity,"receipts":receipts,"learning":integration,"teamOutput":result["verifiedOutput"],"plan":result["plan"],"complex":result["complex"],"correction":result["correction"],"authority":False,"releaseAllowed":False}
            audit.append("REVIEW",final)
            state=audit.finish()
            signed=json.loads((evidence/"evidence.json").read_text())
            assert signed["records"][-1]["kind"]=="REVIEW" and signed["records"][-1]["payloadDigest"]==digest(final)
            (evidence/"integrated.json").write_text(json.dumps(final,ensure_ascii=False))
            (evidence/"integrated.json").chmod(0o600)
            latest=json.loads(sorted(store.glob("checkpoint-*.json"))[-1].read_text())
            assert latest["sequence"]==state["sequence"] and latest["head"]==state["head"]
            print("PILOT_RETENTION_OK sequence="+str(state["sequence"])+" signed_receipts=true separate_process=true local_test_only=true",flush=True)
            print(result["verifiedOutput"],end="",flush=True)
            print("AC073_INTEGRATED "+json.dumps(integration,ensure_ascii=False),flush=True)
            print("PILOT_AUDIT_OK sequence="+str(state["sequence"])+" head="+state["head"]+" copies=4",flush=True)
        finally:
            if not audit.closed:audit.abort()
if __name__=="__main__":main(*sys.argv[1:])
