"""One real model task, no tools or secrets. Output is untrusted data."""
import json,sys,urllib.request,re
from pathlib import Path
MODEL="qwen2.5-coder:1.5b"
PROMPT=("Implement a JavaScript expression using variable s for a Russian calendar's "
        "case-insensitive text search. Normalize uppercase to lowercase with Russian locale, "
        "and make Cyrillic ё and е equivalent by converting every lowercase ё to е. "
        "Keep all other characters unchanged; do not trim. Return only the expression, "
        "using a string method chain with double quotes, no function or semicolon.")
def valid(expression):
    # A closed grammar: no identifiers other than s and the two string methods.
    return isinstance(expression,str) and re.fullmatch(r's\.toLocaleLowerCase\("ru"\)\.replace\(/[а-яё]/g,"[а-яё]"\)|s\.toLocaleLowerCase\("ru"\)\.replaceAll\("[а-яё]","[а-яё]"\)',expression) is not None
def run(path):
    for attempt in range(1,3):
        prompt=PROMPT+(" Your previous output was not an allowed method chain. Use toLocaleLowerCase followed by replace with a global regex, or replaceAll. No whitespace between methods or arguments." if attempt==2 else "")
        data={"model":MODEL,"stream":False,"format":{"type":"object","properties":{"expression":{"type":"string"}},"required":["expression"],"additionalProperties":False},"options":{"temperature":0,"num_predict":128,"num_ctx":1024,"num_thread":2},"messages":[{"role":"system","content":"You are a developer. Propose a code expression as data, with no tool access. Return JSON with expression only."},{"role":"user","content":prompt}]}
        req=urllib.request.Request("http://127.0.0.1:11434/api/chat",data=json.dumps(data).encode(),headers={"Content-Type":"application/json"})
        with urllib.request.urlopen(req,timeout=100) as response:
            raw=response.read(65537)
        assert len(raw)<=65536
        r=json.loads(raw)
        assert r["model"]==MODEL and r["done"] is True and not r["message"].get("tool_calls") and 0<r["eval_count"]<=128
        try:
            v=json.loads(r["message"]["content"])
            expr=v["expression"].strip()
            # Whitespace outside quoted single-letter strings is immaterial.
            expr=re.sub(r"\s+","",expr)
            # Convert equivalent single quotes to the controller's canonical form.
            expr=expr.replace("'",'"')
            if set(v)=={"expression"} and valid(expr):
                print("LIVE_MODEL_PROPOSAL "+json.dumps({"model":MODEL,"attempt":attempt,"tokens":r["eval_count"],"expression":expr},ensure_ascii=False),flush=True)
                with Path(path).open("x",encoding="utf-8") as f:json.dump({"expression":expr},f,ensure_ascii=False)
                return
        except (ValueError,TypeError,KeyError,AttributeError):pass
        print("MODEL_FORMAT_REJECTED attempt="+str(attempt),flush=True)
    raise RuntimeError("model did not generate admissible code")
if __name__=="__main__":run(sys.argv[1])
