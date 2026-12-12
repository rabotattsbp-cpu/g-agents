"""Bounded model planning adapter for the existing supervised pilot.
The model chooses a schedule, never a grant, path, tool, or executable command.
"""
import json
from .infer import MODEL,exact_pairs

TASKS=("mapping","time_search","combined")
SPECIALISTS=TASKS[:2]
SCHEMA={"type":"object","properties":{
    "order":{"type":"array","items":{"type":"string","enum":list(TASKS)},"minItems":3,"maxItems":3},
    "on_failure":{"type":"string","enum":["stop","continue"]},
    "review":{"type":"string","enum":["each","final"]}},
    "required":["order","on_failure","review"],"additionalProperties":False}

def validate_order(order):
    if type(order) not in (tuple,list) or len(order)!=3 or any(type(x) is not str for x in order) or set(order)!=set(TASKS) or order[-1]!="combined":
        raise ValueError("invalid or incomplete dependency order")
    return tuple(order)

def parse_plan(content,priority):
    if priority not in SPECIALISTS:raise ValueError("unknown priority")
    if type(content) is not str or len(content.encode("utf-8"))>4096:raise ValueError("plan size")
    p=json.loads(content,object_pairs_hook=exact_pairs)
    if type(p) is not dict or set(p)!={"order","on_failure","review"}:raise ValueError("plan shape")
    if type(p["order"]) is not list:raise ValueError("plan order shape")
    order=validate_order(p["order"])
    if order[0]!=priority:raise ValueError("priority not respected")
    if p["on_failure"]!="stop" or p["review"]!="each":raise ValueError("unsafe failure/review policy")
    return {"order":list(order),"on_failure":"stop","review":"each"}

def plan(request_model,priority):
    if priority not in SPECIALISTS:raise ValueError("unknown priority")
    if not callable(request_model):raise PermissionError("audited model transport required")
    requirement=("Schedule the approved Calendar search work. "
        "mapping corrects spelling equivalence; time_search adds time fields. "
        "They have no dependency on each other. combined integrates both verified changes. "
        "The urgent specialist task is "+priority+". Complete it before the other specialist. "
        "Each task must be independently reviewed before proceeding; any failure stops the run. "
        "Return JSON only with order (all three task IDs exactly once), on_failure, review.")
    for attempt in (1,2):
        data={"model":MODEL,"stream":False,"format":SCHEMA,"options":{"temperature":0,"num_predict":128,"num_ctx":1024,"num_thread":2},
              "messages":[{"role":"system","content":"You are the planning adviser. Output data only, no authority or tools."},{"role":"user","content":requirement+(" Previous plan was rejected. Recheck all dependencies, priority and review policy." if attempt==2 else "")}]}
        r=request_model("planning",attempt,data)
        if not (type(r) is dict and r.get("model")==MODEL and r.get("done") is True and type(r.get("message")) is dict and r["message"].get("role")=="assistant" and not r["message"].get("tool_calls")):raise ValueError("planner response provenance")
        if not (type(r.get("eval_count")) is int and 0<r["eval_count"]<=128 and type(r.get("prompt_eval_count")) is int and 0<r["prompt_eval_count"]<=1024):raise ValueError("planner token accounting")
        try:
            if r.get("done_reason")!="stop":raise ValueError("incomplete generation")
            proposed=parse_plan(r["message"]["content"],priority)
        except (ValueError,TypeError,KeyError):
            print("PLAN_REJECTED attempt="+str(attempt),flush=True)
            continue
        print("LIVE_PLAN "+json.dumps({"priority":priority,"attempt":attempt,"tokens":r["eval_count"],"prompt_tokens":r["prompt_eval_count"],**proposed}),flush=True)
        return proposed
    raise RuntimeError("model did not generate admissible plan")
