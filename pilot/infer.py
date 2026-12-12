"""One real model task, no tools or secrets. Output is untrusted data."""
import json,sys,urllib.request,re
from pathlib import Path
MODEL="qwen3:4b-instruct"
PROMPT=("Implement a JavaScript expression using variable s for a Russian calendar's "
        "case-insensitive text search. Normalize uppercase to lowercase with Russian locale, "
        "and make Cyrillic ё and е equivalent by converting every lowercase ё to е. "
        "Keep all other characters unchanged; do not trim. Return only the expression, "
        "using a string method chain with double quotes, no function or semicolon.")
EXPRESSION_PATTERN=r's\.toLocaleLowerCase\("ru"\)\.replace\(/[а-яё]/g,"[а-яё]"\)|s\.toLocaleLowerCase\("ru"\)\.replaceAll\("[а-яё]","[а-яё]"\)'
def valid(expression):
    # Same closed grammar and semantic checks as the existing pilot.
    return isinstance(expression,str) and re.fullmatch(EXPRESSION_PATTERN,expression) is not None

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
def run(path):
    for attempt in range(1,3):
        prompt=PROMPT+(" Your previous output was not an allowed method chain. Use toLocaleLowerCase followed by replace with a global regex, or replaceAll. No whitespace between methods or arguments." if attempt==2 else "")
        data={"model":MODEL,"stream":False,"format":{"type":"object","properties":{"expression":{"type":"string","pattern":"^(?:"+EXPRESSION_PATTERN+")$"}},"required":["expression"],"additionalProperties":False},"options":{"temperature":0,"num_predict":128,"num_ctx":1024,"num_thread":2},"messages":[{"role":"system","content":"You are a developer. Propose a code expression as data, with no tool access. Return JSON with expression only."},{"role":"user","content":prompt}]}
        req=urllib.request.Request("http://127.0.0.1:11434/api/chat",data=json.dumps(data).encode(),headers={"Content-Type":"application/json"})
        # No proxy inherited from the runner; inference is loopback-only.
        opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(req,timeout=100) as response:
            raw=response.read(65537)
        assert len(raw)<=65536
        r=json.loads(raw)
        assert r["model"]==MODEL and r["done"] is True and r["message"]["role"]=="assistant" and not r["message"].get("tool_calls")
        assert type(r["eval_count"]) is int and 0<r["eval_count"]<=128
        assert type(r["prompt_eval_count"]) is int and 0<r["prompt_eval_count"]<=1024
        try:
            if r.get("done_reason")!="stop": raise ValueError("incomplete generation")
            expr=parse_proposal(r["message"]["content"])
            print("LIVE_MODEL_PROPOSAL "+json.dumps({"model":MODEL,"attempt":attempt,"tokens":r["eval_count"],"prompt_tokens":r["prompt_eval_count"],"expression":expr},ensure_ascii=False),flush=True)
            with Path(path).open("x",encoding="utf-8") as f:json.dump({"expression":expr},f,ensure_ascii=False)
            return
        except (ValueError,TypeError,KeyError,AttributeError):pass
        print("MODEL_FORMAT_REJECTED attempt="+str(attempt),flush=True)
    raise RuntimeError("model did not generate admissible code")
if __name__=="__main__":run(sys.argv[1])
