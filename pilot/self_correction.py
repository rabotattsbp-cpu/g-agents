"""Bounded repair adapter. Only typed observations from the trusted sandbox."""
import hashlib,json
from pathlib import Path
from . import multi_term as m
from .infer import MODEL,exact_pairs

CASES={"missing_term":("елка missing",["a"],[]),"tab_separator":("елка\t10:00",[],["a"])}
class RepairableFailure(RuntimeError):
    def __init__(self,observation):
        super().__init__("bounded functional counterexample")
        self.observation=observation

def validate_observation(v):
    if type(v) is not dict or set(v)!={"kind","probe","actual","expected","candidate_sha256"} or v["kind"]!="repair_counterexample" or type(v["probe"]) is not str or v["probe"] not in (*CASES,"diagnosis"):raise ValueError("invalid diagnostic shape")
    if v["probe"]=="diagnosis":
        a=v["actual"]
        if type(a) is not dict or set(a)!={"cause","title","time","combined"} or a["cause"] not in ("category","time_fields") or a["title"]!=["a"] or a["time"]!=["a"] or a["combined"]!=[] or v["expected"]!={"title":["a"],"time":["a"],"combined":["a"]}:raise ValueError("invalid diagnosis observations")
        query=None
    else:
        query,actual,expected=CASES[v["probe"]]
        if v["actual"]!=actual or v["expected"]!=expected:raise ValueError("invalid diagnostic values")
    sha=v["candidate_sha256"]
    if type(sha) is not str or len(sha)!=64 or any(c not in "0123456789abcdef" for c in sha):raise ValueError("invalid candidate digest")
    return query

def counterexample(result,original,proposal):
    if not m.validate(proposal) or type(result) is not dict or result.get("state")!="failed":raise ValueError("invalid failed proposal")
    r=result.get("result")
    if type(r) is not dict or type(r.get("exit_code")) is not int or r["exit_code"]!=42 or r.get("timed_out") is not False:raise ValueError("nonrepairable sandbox failure")
    raw=r.get("output")
    if type(raw) is not str or len(raw.encode("utf-8"))>1024:raise ValueError("diagnostic output limit")
    v=json.loads(raw,object_pairs_hook=exact_pairs)
    validate_observation(v)
    if v["probe"]=="diagnosis" and v["actual"]["cause"]!=proposal["plan"]["cause"]:raise ValueError("diagnosis provenance mismatch")
    if v["candidate_sha256"]!=hashlib.sha256(m.patch(original,proposal).encode()).hexdigest():raise ValueError("counterexample digest mismatch")
    return v

def repair(path,previous,observation,request_model):
    if not m.validate(previous) or not callable(request_model):raise ValueError("invalid repair request")
    query=validate_observation(observation)
    if query is None:
        if observation["actual"]["cause"]!=previous["plan"]["cause"]:raise ValueError("diagnosis provenance mismatch")
        evidence="Measured baseline with category=all: query 'елка' returned ['a']; query '10:00' returned ['a']; query 'елка 10:00' returned []. Required combined result ['a']. Your previous cause label was rejected by the diagnostic check. Reassess which explanation fits these measurements."
    else:
        evidence="Public fixture: title Ёлка, start 10:00. Query "+json.dumps(query,ensure_ascii=False)+" returned event IDs "+json.dumps(observation["actual"])+", required "+json.dumps(observation["expected"])+"."
    prompt=("Repair the previous Calendar search algorithm after a measured sandbox failure. Previous plan: "+json.dumps(previous["plan"])+". "+evidence+
        ". Every term must occur in a searchable field, tabs and spaces are separators, order of words does not matter, empty query keeps selected category. "
        "cause labels: whole_query=whole string matched against one field, category=category filter, time_fields=missing times. "
        "match labels: all=every term, any=at least one. separator labels: whitespace=tabs and spaces, space=literal space. "
        "Preserve correct aspects of previous plan. Return only cause, match, separator.")
    data={"model":MODEL,"stream":False,"format":m.SCHEMA,"options":{"temperature":0,"num_predict":128,"num_ctx":1024,"num_thread":2},
          "messages":[{"role":"system","content":"You are a developer adviser. Output data only, no tools or authority."},{"role":"user","content":prompt}]}
    r=request_model("multi_term_repair",1,data)
    if not (type(r) is dict and r.get("model")==MODEL and r.get("done") is True and r.get("done_reason")=="stop" and type(r.get("message")) is dict and r["message"].get("role")=="assistant" and not r["message"].get("tool_calls")):raise ValueError("repair response provenance")
    if not (type(r.get("eval_count")) is int and 0<r["eval_count"]<=128 and type(r.get("prompt_eval_count")) is int and 0<r["prompt_eval_count"]<=1024):raise ValueError("repair token accounting")
    proposed=m.parse(r["message"]["content"])
    if proposed==previous["plan"]:raise ValueError("unchanged repair")
    envelope={"base":previous["base"],"plan":proposed}
    with Path(path).open("x",encoding="utf-8") as f:json.dump(envelope,f,ensure_ascii=False)
    print("LIVE_MULTI_TERM_REPAIR "+json.dumps({"attempt":1,"tokens":r["eval_count"],"prompt_tokens":r["prompt_eval_count"],**proposed}),flush=True)
    return envelope
