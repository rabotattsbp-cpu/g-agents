"""One real model task, no tools or secrets. Output is untrusted data."""
import json,sys,urllib.request,urllib.error,http.client,re
from pathlib import Path
MODEL="qwen3:4b-instruct"
PROMPT=("A Russian calendar search must treat ё and е as equivalent after Russian locale lowercasing. "
        "Canonical spelling must contain ordinary е, not ё. Choose the lowercase source character and its replacement. "
        "Use exactly one character for source and one for target. Return JSON with keys source and target only.")
SCHEMA={"type":"object","properties":{"source":{"type":"string"},"target":{"type":"string"}},"required":["source","target"],"additionalProperties":False}
EXPRESSION_PATTERN=r's\.toLocaleLowerCase\("ru"\)\.replace\(/[а-яё]/g,"[а-яё]"\)|s\.toLocaleLowerCase\("ru"\)\.replaceAll\("[а-яё]","[а-яё]"\)'
def valid(expression):
    # Same closed grammar and semantic checks as the existing pilot.
    return isinstance(expression,str) and re.fullmatch(EXPRESSION_PATTERN,expression) is not None

LETTERS={"yo":"ё","ye":"е","ya":"я","yu":"ю"}
FIELDS={"source","target","scope"}
def compile_plan(plan):
    if type(plan) is not dict or set(plan)!=FIELDS or any(type(v) is not str for v in plan.values()):
        raise ValueError("invalid plan shape")
    if plan["source"] not in LETTERS or plan["target"] not in LETTERS or plan["scope"]!="all" or plan["source"]==plan["target"]:
        raise ValueError("invalid replacement plan")
    expression='s.toLocaleLowerCase("ru").replaceAll('+json.dumps(LETTERS[plan["source"]],ensure_ascii=False)+','+json.dumps(LETTERS[plan["target"]],ensure_ascii=False)+')'
    if not valid(expression):raise ValueError("compiled expression outside grammar")
    return expression
def valid_task_expression(expression):
    if not valid(expression):return False
    return expression in ('s.toLocaleLowerCase("ru").replaceAll("ё","е")','s.toLocaleLowerCase("ru").replace(/ё/g,"е")')

def exact_pairs(pairs):
    out={}
    for k,v in pairs:
        if k in out: raise ValueError("duplicate key")
        out[k]=v
    return out

def parse_proposal(content):
    if not isinstance(content,str) or len(content.encode("utf-8"))>4096:
        raise ValueError("invalid proposal size")
    v=json.loads(content,object_pairs_hook=exact_pairs)
    if type(v) is not dict or set(v)!={"expression"} or type(v["expression"]) is not str:
        raise ValueError("invalid proposal schema")
    expr=v["expression"]
    if not valid(expr): raise ValueError("invalid expression")
    return expr
def parse_mapping(content):
    if not isinstance(content,str) or len(content.encode("utf-8"))>4096:
        raise ValueError("invalid mapping size")
    v=json.loads(content,object_pairs_hook=exact_pairs)
    if type(v) is not dict or set(v)!={"source","target"}:
        raise ValueError("invalid mapping schema")
    for key in ("source","target"):
        if type(v[key]) is not str or re.fullmatch(r"[а-яё]",v[key]) is None:
            raise ValueError("invalid mapping character")
    # Trusted fixed template. The model chooses both characters; no correct
    # mapping is inserted by the controller. Semantic checks stay in pilot.run.
    expr='s.toLocaleLowerCase("ru").replaceAll("'+v["source"]+'","'+v["target"]+'")'
    if not valid(expr): raise ValueError("invalid expression")
    return expr

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None

def request_local(data):
    """Low-level isolated worker; trusted controller audits each request."""
    opener=urllib.request.build_opener(NoRedirect(),urllib.request.ProxyHandler({}))
    req=urllib.request.Request("http://127.0.0.1:11434/api/chat",data=json.dumps(data).encode(),headers={"Content-Type":"application/json"})
    try:
        with opener.open(req,timeout=100) as response:
            raw=response.read(65537)
    except (OSError,urllib.error.URLError,http.client.HTTPException) as e:
        print("MODEL_TRANSPORT_FAILURE type="+type(e).__name__,flush=True)
        raise RuntimeError("local inference transport failed") from None
    if len(raw)>65536: raise ValueError("response limit")
    r=json.loads(raw,object_pairs_hook=exact_pairs)
    return r

def run(path,task="mapping",request_model=None):
    if not callable(request_model):raise PermissionError("audited model transport required")
    from . import time_search
    if task not in ("mapping","time_search"):raise ValueError("unknown task")
    task_prompt,task_schema=(PROMPT,SCHEMA) if task=="mapping" else (time_search.PROMPT,time_search.SCHEMA)
    feedback=""
    for attempt in range(1,3):
        prompt=task_prompt+feedback+((" Return a JSON object with exactly two single Cyrillic characters." if task=="mapping" else " Return exactly two distinct field names.") if attempt==2 else "")
        data={"model":MODEL,"stream":False,"format":task_schema,"options":{"temperature":0,"num_predict":128,"num_ctx":1024,"num_thread":2},"messages":[{"role":"system","content":"You are a developer adviser. Output data only, no tools or commands."},{"role":"user","content":prompt}]}
        r=request_model(task,attempt,data)
        if not (r["model"]==MODEL and r["done"] is True and r["message"]["role"]=="assistant" and not r["message"].get("tool_calls")):
            raise ValueError("response provenance")
        if not (type(r["eval_count"]) is int and 0<r["eval_count"]<=128 and type(r["prompt_eval_count"]) is int and 0<r["prompt_eval_count"]<=1024):
            raise ValueError("token accounting")
        try:
            if r.get("done_reason")!="stop": raise ValueError("incomplete generation")
            proposal={"expression":parse_mapping(r["message"]["content"])} if task=="mapping" else time_search.parse(r["message"]["content"])
        except (ValueError,TypeError,KeyError,AttributeError):
            print("MODEL_FORMAT_REJECTED attempt="+str(attempt),flush=True)
            continue
        if task=="mapping" and not valid_task_expression(proposal["expression"]):
            print("MODEL_SEMANTIC_REJECTED attempt="+str(attempt),flush=True)
            feedback=" Previous plan did not preserve the required canonical spelling. Re-read the source-to-target direction."
            continue
        print("LIVE_MODEL_PROPOSAL "+json.dumps({"model":MODEL,"attempt":attempt,"tokens":r["eval_count"],"prompt_tokens":r["prompt_eval_count"],**proposal,"protocol":task},ensure_ascii=False),flush=True)
        with Path(path).open("x",encoding="utf-8") as f:json.dump(proposal,f,ensure_ascii=False)
        return
    raise RuntimeError("model did not generate admissible proposal")
if __name__=="__main__":
    if sys.argv[1:]!=["--worker"]:raise PermissionError("use audited pilot session")
    raw=sys.stdin.buffer.read(16385)
    if len(raw)>16384:raise ValueError("worker request limit")
    print(json.dumps(request_local(json.loads(raw,object_pairs_hook=exact_pairs)),ensure_ascii=False))
