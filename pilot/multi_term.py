"""AC-07.5: diagnose and propose a multi-field query algorithm.
Only typed choices are allowed; no model-authored executable code.
"""
import json
from pathlib import Path
from . import combined_search,time_search
from .infer import MODEL,exact_pairs

CHECKS=16
REVIEW_CHECKS=764
CHOICES={"cause":("whole_query","category","time_fields"),"match":("all","any"),"separator":("whitespace","space")}
SCHEMA={"type":"object","properties":{k:{"type":"string","enum":list(v)} for k,v in CHOICES.items()},"required":list(CHOICES),"additionalProperties":False}
def validate_plan(p):
    return type(p) is dict and set(p)==set(CHOICES) and all(type(p[k]) is str and p[k] in CHOICES[k] for k in CHOICES)
def parse(content):
    if type(content) is not str or len(content.encode("utf-8"))>4096:raise ValueError("multi-term proposal size")
    p=json.loads(content,object_pairs_hook=exact_pairs)
    if not validate_plan(p):raise ValueError("multi-term proposal shape")
    return p
def validate(p):
    return type(p) is dict and set(p)=={"base","plan"} and combined_search.validate(p["base"]) and validate_plan(p["plan"])
def changes(p):
    if not validate(p):raise ValueError("invalid multi-term proposal")
    q=p["plan"]
    fields=time_search.patch(p["base"]["time_search"])
    old="!q||"+fields+".some(s=>normalizeSearchText(s).includes(q))"
    new="terms."+("every" if q["match"]=="all" else "some")+"(term=>"+fields+".some(s=>normalizeSearchText(s).includes(term)))"
    split=r"/\s+/" if q["separator"]=="whitespace" else '" "'
    return [('const q=normalizeSearchText(query.trim());','const terms=normalizeSearchText(query.trim()).split('+split+').filter(Boolean);'),(old,new)]
def patch(original,p):
    if not validate(p):raise ValueError("invalid multi-term proposal")
    candidate=combined_search.patch(original,p["base"])
    for a,b in changes(p):
        if candidate.count(a)!=1:raise ValueError("stale or ambiguous multi-term source")
        candidate=candidate.replace(a,b,1)
    return candidate
def propose(path,base,request_model):
    if not combined_search.validate(base) or not callable(request_model):raise ValueError("trusted reviewed dependency required")
    # Actual predecessor's search implementation, not a fabricated failure log.
    source='const q=normalizeSearchText(query.trim()); return events.filter(e=>(category==="all"||e.category===category)&&(!q||'+time_search.patch(base["time_search"])+'.some(s=>normalizeSearchText(s).includes(q)))).sort(order)'
    prompt=("Diagnose the current Calendar search and choose an algorithm for a new requirement. Source: "+source+
        ". Event title Ёлка, start 10:00: query 'елка 10:00' should match, also with tabs or repeated whitespace, in any word order. "
        "Every query term must be present in at least one searchable field; a missing term must exclude the event. Empty query keeps all events in selected category. "
        "The preceding failed sandbox run established these observations for the same public fixture: with category=all, query 'елка' returned event a, query '10:00' returned event a, but query 'елка 10:00' returned no event. "
        "Interpret the cause labels as follows: whole_query means matching the entire query against a single field; category means the category equality predicate; time_fields means missing searchable time fields. "
        "For match, all means every term must match; any means at least one term. For separator, whitespace includes tabs and spaces; space means literal space only. "
        "Determine the cause consistent with all three observations and the source. Return only JSON keys cause, match, separator. Preserve existing normalization, time fields, ordering and category.")
    for attempt in (1,2):
        data={"model":MODEL,"stream":False,"format":SCHEMA,"options":{"temperature":0,"num_predict":128,"num_ctx":1024,"num_thread":2},
              "messages":[{"role":"system","content":"You are a developer adviser. Diagnose source; output data only, no tools or authority."},{"role":"user","content":prompt+(" Previous response was malformed. Return only the required fields." if attempt==2 else "")}]}
        r=request_model("multi_term",attempt,data)
        if not (type(r) is dict and r.get("model")==MODEL and r.get("done") is True and type(r.get("message")) is dict and r["message"].get("role")=="assistant" and not r["message"].get("tool_calls")):raise ValueError("multi-term response provenance")
        if not (type(r.get("eval_count")) is int and 0<r["eval_count"]<=128 and type(r.get("prompt_eval_count")) is int and 0<r["prompt_eval_count"]<=1024):raise ValueError("multi-term token accounting")
        try:
            if r.get("done_reason")!="stop":raise ValueError("incomplete generation")
            p=parse(r["message"]["content"])
        except (ValueError,TypeError,KeyError):
            print("MULTI_TERM_FORMAT_REJECTED attempt="+str(attempt),flush=True)
            continue
        envelope={"base":base,"plan":p}
        with Path(path).open("x",encoding="utf-8") as f:json.dump(envelope,f,ensure_ascii=False)
        print("LIVE_MULTI_TERM "+json.dumps({"attempt":attempt,"tokens":r["eval_count"],"prompt_tokens":r["prompt_eval_count"],**p}),flush=True)
        return envelope
    raise RuntimeError("model did not generate admissible multi-term proposal")

# Reuse the already tested combined compiler in the sandbox, then compile only
# the two new fragments. The trusted controller separately constructs exact diff.
DRIVER=combined_search.DRIVER.split("fs.writeFileSync('candidate.mjs',candidate);",1)[0].replace(
    "const p=JSON.parse(fs.readFileSync('proposal.json','utf8'));",
    "const envelope=JSON.parse(fs.readFileSync('proposal.json','utf8')); const p=envelope.base;")
DRIVER+=r"""
assert.deepEqual(Object.keys(envelope).sort(),['base','plan']);
const plan=envelope.plan;
assert.deepEqual(Object.keys(plan).sort(),['cause','match','separator']);
assert.ok(['whole_query','category','time_fields'].includes(plan.cause));
assert.ok(['all','any'].includes(plan.match));
assert.ok(['whitespace','space'].includes(plan.separator));
fs.writeFileSync('combined-baseline.mjs',candidate);
const fieldList=oldList.slice(0,-1)+fields.map(k=>',e.'+k+'??""').join('')+']';
const split=plan.separator==='whitespace'?'/\\s+/':'" "';
const qOld='const q=normalizeSearchText(query.trim());';
const qNew='const terms=normalizeSearchText(query.trim()).split('+split+').filter(Boolean);';
const fOld='!q||'+fieldList+'.some(s=>normalizeSearchText(s).includes(q))';
const fNew='terms.'+(plan.match==='all'?'every':'some')+'(term=>'+fieldList+'.some(s=>normalizeSearchText(s).includes(term)))';
for(const [a,b] of [[qOld,qNew],[fOld,fNew]]){assert.equal(candidate.split(a).length,2);candidate=candidate.replace(a,b);}
fs.writeFileSync('candidate.mjs',candidate);
const baseline=await import('./combined-baseline.mjs');
const original=await import('./core.mjs');
const modified=await import('./candidate.mjs');
const base={date:'2026-12-11',start:'10:00',end:'11:00',note:'',allDay:false,category:'work'};
const entries=[
 {...base,id:'a',title:'Ёлка'},
 {...base,id:'b',title:'Встреча',note:'Семён',start:'11:00',end:'12:30',category:'personal'},
 {...base,id:'c',title:'Ёж',allDay:true,start:null,end:null},
 {...base,id:'d',title:'План',start:'08:15',end:'09:45'}
];
const ids=(api,q,c='all')=>api.searchEvents(entries,q,c).map(e=>e.id).sort();
assert.deepEqual(ids(baseline,'елка 10:00'),[]);
assert.deepEqual(ids(baseline,'елка'),['a']);
assert.deepEqual(ids(baseline,'10:00'),['a']);
const {createHash}=await import('node:crypto');
// Baseline assertions above establish the actual observations. Report a
// diagnostic mismatch separately from a functional mismatch.
if(plan.cause!=='whole_query'){
 console.log(JSON.stringify({kind:'repair_counterexample',probe:'diagnosis',actual:{cause:plan.cause,title:ids(baseline,'елка'),time:ids(baseline,'10:00'),combined:ids(baseline,'елка 10:00')},expected:{title:['a'],time:['a'],combined:['a']},candidate_sha256:createHash('sha256').update(candidate).digest('hex')}));
 process.exit(42);
}
assert.equal(plan.cause,'whole_query');
for(const [probe,query,expected] of [
 ['missing_term','елка missing',[]],
 ['tab_separator','елка\t10:00',['a']]
]){
 const actual=ids(modified,query);
 if(JSON.stringify(actual)!==JSON.stringify(expected)){
  console.log(JSON.stringify({kind:'repair_counterexample',probe,actual,expected,candidate_sha256:createHash('sha256').update(candidate).digest('hex')}));
  process.exit(42);
 }
}
assert.deepEqual(ids(modified,'елка 10:00'),['a']);
assert.deepEqual(ids(modified,'10:00 ЁЛКА'),['a']);
assert.deepEqual(ids(modified,'елка\t10:00'),['a']);
assert.deepEqual(ids(modified,'елка   10:00'),['a']);
assert.deepEqual(ids(modified,'семен 12:30'),['b']);
assert.deepEqual(ids(modified,'елка missing'),[]);
assert.deepEqual(ids(modified,'елка 12:30'),[]);
assert.deepEqual(ids(modified,'елка 10:00','personal'),[]);
assert.deepEqual(ids(modified,'еж'),['c']);
assert.deepEqual(ids(modified,'еж null'),[]);
assert.deepEqual(ids(modified,'   ','work'),['a','c','d']);
assert.deepEqual(ids(modified,'2026-12-11'),['a','b','c','d']);
assert.deepEqual(ids(modified,'11:00'),['a','b']);
assert.deepEqual(modified.monthGrid(2026,12),original.monthGrid(2026,12));
assert.equal(modified.encodeEvents(entries),original.encodeEvents(entries));
console.log(JSON.stringify({kind:'candidate',candidate,baseline:'FAIL_EXPECTED',checks:16}));
"""
INDEPENDENT=r"""
import assert from 'node:assert/strict';
import {searchEvents as search} from './candidate.mjs';
const time=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
const base={id:'probe',title:'ЁЖ',note:'СЕМЁН',date:'2026-12-11',allDay:false,category:'work'};
let checks=0;
for(let n=0;n<1425;n+=15){
 const e={...base,start:time(n),end:time(n+15)};
 assert.equal(search([e],'еж '+e.start).length,1);
 assert.equal(search([e],e.end+'\tсемен').length,1);
 assert.equal(search([e],'семен   еж '+e.end).length,1);
 assert.equal(search([e],'еж '+e.start,'personal').length,0);
 assert.equal(search([e],e.start+' missing').length,0);
 assert.equal(search([e],'ежx '+e.end).length,0);
 assert.equal(search([e],e.start).length,1);
 assert.equal(search([e],'  ','work').length,1);
 checks+=8;
}
const allDay={...base,allDay:true,start:null,end:null};
assert.equal(search([allDay],'еж семен').length,1);
assert.equal(search([allDay],'еж null').length,0);
assert.equal(search([allDay],'еж 00:00').length,0);
assert.equal(search([allDay],'','personal').length,0);
console.log("INDEPENDENT_CHECKS="+(checks+4));
"""
