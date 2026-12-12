"""Typed model proposal with exact canonical semantic verification."""
import json,re,sys,urllib.request
from pathlib import Path
MODEL="qwen3:4b-instruct"
LETTERS={"yo":"ё","ye":"е","ya":"я","yu":"ю"}
FIELDS={"source","target","scope"}
PROMPT=("A Russian calendar already lowercases queries and fields. "
        "Use ordinary Cyrillic е as canonical spelling. Convert every ё to е after lowercase. "
        "Never convert ordinary е to ё. Preserve unrelated letters. "
        "Use ASCII codes yo for ё, ye for е, ya for я, yu for ю. "
        "Choose source, target, scope (all or first). Return three JSON fields only.")
SCHEMA={"type":"object","properties":{"source":{"type":"string","enum":list(LETTERS)},"target":{"type":"string","enum":list(LETTERS)},"scope":{"type":"string","enum":["all","first"]}},"required":["source","target","scope"],"additionalProperties":False}
def valid(expression):
    return type(expression) is str and re.fullmatch(r's\.toLocaleLowerCase\("ru"\)\.replaceAll\("[а-яё]","[а-яё]"\)',expression) is not None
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
    source,target=re.search(r'replaceAll\("([а-яё])","([а-яё])"\)',expression).groups()
    probes=["ЁЖ","ЕЛЕНА","Семён","Ё и ё","ЯЮ","  A123  ",""]
    return all(s.lower().replace(source,target)==s.lower().replace("ё","е") for s in probes)
def worker():
    # Trusted worker, invoked only inside the isolated model network namespace.
    data=json.loads(sys.stdin.buffer.read(16385))
    req=urllib.request.Request("http://127.0.0.1:11434/api/chat",data=json.dumps(data).encode(),headers={"Content-Type":"application/json"})
    with urllib.request.urlopen(req,timeout=100) as response:raw=response.read(65537)
    if len(raw)>65536:raise ValueError("model response too large")
    sys.stdout.buffer.write(raw)
def run(path,request_model):
    feedback=""
    for attempt in range(1,3):
        data={"model":MODEL,"stream":False,"format":SCHEMA,"options":{"temperature":0,"num_predict":128,"num_ctx":1024,"num_thread":2},"messages":[{"role":"system","content":"You are a developer. Choose a typed replacement plan. Return JSON only. You have no tools."},{"role":"user","content":PROMPT+feedback}]}
        r=request_model(data)
        assert r["model"]==MODEL and r["done"] is True and not r["message"].get("tool_calls") and 0<r["eval_count"]<=128
        try:
            if r.get("done_reason")=="length":raise ValueError("truncated")
            plan=json.loads(r["message"]["content"])
            expr=compile_plan(plan)
            if not valid_task_expression(expr):
                print("MODEL_SEMANTIC_REJECTED attempt="+str(attempt),flush=True)
                feedback=" Previous plan reversed the required canonical direction. Re-read the requirement."
                continue
        except (ValueError,TypeError,KeyError,AttributeError):
            print("MODEL_FORMAT_REJECTED attempt="+str(attempt),flush=True)
            feedback=" Return all three fields using the listed values only."
            continue
        print("LIVE_MODEL_PROPOSAL "+json.dumps({"model":MODEL,"attempt":attempt,"tokens":r["eval_count"],"plan":plan,"expression":expr},ensure_ascii=False),flush=True)
        with Path(path).open("x",encoding="utf-8") as f:json.dump({"expression":expr},f,ensure_ascii=False)
        return
    raise RuntimeError("model did not generate admissible plan")
if __name__=="__main__":
    if sys.argv[1:]!=["--worker"]:raise SystemExit("use audited session")
    worker()
