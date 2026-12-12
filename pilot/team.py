"""Thin supervised pilot adapter, not an autonomous agent engine.
The trusted controller assigns fixed tasks; the same pinned local model advises
two specialists in separate processes. Gateway remains the authorization boundary.
"""
import hashlib,json,os,re,subprocess,sys
from pathlib import Path
from types import MappingProxyType
from .infer import exact_pairs,valid_task_expression
from . import time_search,combined_search
from .planner import validate_order

ROLES=MappingProxyType({"mapping":"developer_text","time_search":"developer_time","combined":"developer_integration"})
TASKS=("mapping","time_search","combined")
COUNTS=MappingProxyType({"mapping":(11,2188),"time_search":(14,382),"combined":(11,573)})
def digest(p):
    return hashlib.sha256(json.dumps(p,sort_keys=True,ensure_ascii=False,separators=(",",":")).encode()).hexdigest()
def valid(task,p):
    if task=="mapping":return type(p) is dict and set(p)=={"expression"} and valid_task_expression(p["expression"])
    if task=="time_search":return time_search.validate(p) and {p["first"],p["second"]}=={"start","end"}
    if task=="combined":return combined_search.validate(p)
    return False
def read_proposal(path,task):
    with Path(path).open("rb") as f:raw=f.read(4097)
    if len(raw)>4096:raise ValueError("proposal limit")
    p=json.loads(raw.decode("utf-8"),object_pairs_hook=exact_pairs)
    if not valid(task,p):raise ValueError("invalid task proposal")
    return p
def verify_receipt(task,proposal,receipt):
    n,m=COUNTS[task]
    expected={"task":task,"actor":ROLES[task],"reviewer":"inspector","proposal_sha256":digest(proposal),
              "checks":n,"review_checks":m,"original_unchanged":True,"archive_unchanged":True}
    if type(receipt) is not dict or set(receipt)!=set(expected)|{"candidate_sha256"}:
        raise ValueError("receipt shape")
    if any(type(receipt[k]) is not type(v) or receipt[k]!=v for k,v in expected.items()):
        raise ValueError("receipt mismatch")
    if type(receipt["candidate_sha256"]) is not str or not re.fullmatch(r"[a-f0-9]{64}",receipt["candidate_sha256"]):
        raise ValueError("candidate digest")
    return dict(receipt)

def execute(directory,infer,review,emit=print,*,perform=None,order=TASKS):
    """Controller-local run, no resume, no automatic retry, no receipt from model text."""
    # Dependency-injected fixture callbacks remain usable in unit tests only.
    if perform is None:perform=lambda action,details,call:call()
    order=validate_order(order)
    root=Path(directory)
    root.mkdir(mode=0o700,parents=False,exist_ok=False)
    proposals={};receipts={}
    for task in order:
        path=root/(task+".json")
        details={"task":task,"actor":ROLES[task]}
        perform("team.assign",details,lambda:{"assigned":True})
        if task=="combined":
            if set(receipts)!={"mapping","time_search"}:raise RuntimeError("missing reviewed dependencies")
            def compose():
                p={"mapping":proposals["mapping"],"time_search":proposals["time_search"]}
                if not valid(task,p):raise ValueError("invalid composition")
                with path.open("x",encoding="utf-8") as f:json.dump(p,f,ensure_ascii=False)
                return p
            p=perform("team.compose",{**details,"dependencies":[receipts[k]["candidate_sha256"] for k in ("mapping","time_search")]},compose)
        else:
            emit("TEAM_ASSIGNED "+json.dumps({"task":task,"actor":ROLES[task]},sort_keys=True))
            infer(task,path)
            p=read_proposal(path,task)
        # Bind the actual proposal to the completed controller-side review.
        # Neither an exit code alone nor a textual model verdict is accepted.
        def checked_review():
            receipt=verify_receipt(task,p,review(path,task))
            if digest(read_proposal(path,task))!=digest(p):raise ValueError("proposal changed during review")
            return receipt
        receipt=perform("team.review",{**details,"reviewer":"inspector","proposal_sha256":digest(p)},checked_review)
        proposals[task]=p;receipts[task]=receipt
        emit("TEAM_REVIEWED "+json.dumps(receipt,sort_keys=True))
    emit("TEAM_COMPLETE "+json.dumps({"tasks":len(receipts),"roles":list(ROLES.values())+["inspector"],"authority":False,"releaseAllowed":False},sort_keys=True))
    # Preserve the canonical receipt order for the existing Memory schema.
    return {task:receipts[task] for task in TASKS}

if __name__=="__main__":raise PermissionError("use audited pilot session")
