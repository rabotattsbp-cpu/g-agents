"""Compose two independently tested, bounded model proposals. No new inference."""
import json,sys
from pathlib import Path
from . import time_search
from .infer import valid_task_expression,exact_pairs

CHECKS=11
REVIEW_CHECKS=573
OLD='export function searchEvents(events,query,category="all"){const q=query.trim().toLocaleLowerCase("ru");'
OLD_FIELD='s.toLocaleLowerCase("ru").includes(q)'

def validate(p):
    if type(p) is not dict or set(p)!={"mapping","time_search"}:return False
    m,t=p["mapping"],p["time_search"]
    return (type(m) is dict and set(m)=={"expression"} and valid_task_expression(m["expression"])
            and time_search.validate(t) and {t["first"],t["second"]}=={"start","end"})

def parse(raw):
    if not isinstance(raw,str) or len(raw.encode("utf-8"))>4096:raise ValueError("combined proposal limit")
    p=json.loads(raw,object_pairs_hook=exact_pairs)
    if not validate(p):raise ValueError("combined proposal rejected")
    return p

def changes(p):
    if not validate(p):raise ValueError("combined proposal rejected")
    return [
        (OLD,'const normalizeSearchText=s=>'+p["mapping"]["expression"]+';\nexport function searchEvents(events,query,category="all"){const q=normalizeSearchText(query.trim());'),
        (OLD_FIELD,"normalizeSearchText(s).includes(q)"),
        (time_search.OLD,time_search.patch(p["time_search"]))
    ]

def patch(original,p):
    candidate=original
    for old,new in changes(p):
        if candidate.count(old)!=1:raise ValueError("stale or ambiguous source")
        candidate=candidate.replace(old,new,1)
    return candidate

def compose(mapping_path,time_path,output_path):
    def read(path):
        with Path(path).open("rb") as f:raw=f.read(4097)
        if len(raw)>4096:raise ValueError("proposal limit")
        return json.loads(raw.decode("utf-8"),object_pairs_hook=exact_pairs)
    p={"mapping":read(mapping_path),"time_search":read(time_path)}
    if not validate(p):raise ValueError("combined proposal rejected")
    with Path(output_path).open("x",encoding="utf-8") as f:json.dump(p,f,ensure_ascii=False)

DRIVER=r"""
import fs from 'node:fs';
import assert from 'node:assert/strict';
const before=fs.readFileSync('core.mjs','utf8');
const p=JSON.parse(fs.readFileSync('proposal.json','utf8'));
assert.deepEqual(Object.keys(p).sort(),['mapping','time_search']);
assert.deepEqual(Object.keys(p.mapping),['expression']);
assert.deepEqual(Object.keys(p.time_search).sort(),['first','second']);
const expr=p.mapping.expression;
assert.ok(['s.toLocaleLowerCase("ru").replaceAll("ё","е")','s.toLocaleLowerCase("ru").replace(/ё/g,"е")'].includes(expr));
const fields=[p.time_search.first,p.time_search.second];
assert.deepEqual([...fields].sort(),['end','start']);
const old='export function searchEvents(events,query,category="all"){const q=query.trim().toLocaleLowerCase("ru");';
const oldField='s.toLocaleLowerCase("ru").includes(q)';
const oldList='[e.title,e.note,e.date,e.endDate??"",e.repeatUntil??"",REPEATS[e.repeat??"none"],CATEGORIES[e.category]]';
const replacements=[
 [old,'const normalizeSearchText=s=>'+expr+';\nexport function searchEvents(events,query,category="all"){const q=normalizeSearchText(query.trim());'],
 [oldField,'normalizeSearchText(s).includes(q)'],
 [oldList,oldList.slice(0,-1)+fields.map(k=>',e.'+k+'??""').join('')+']']
];
let candidate=before;
for(const [a,b] of replacements){assert.equal(candidate.split(a).length,2);candidate=candidate.replace(a,b);}
fs.writeFileSync('candidate.mjs',candidate);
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
assert.deepEqual(ids(original,'елка'),[]);
assert.deepEqual(ids(original,'12:30'),[]);
assert.deepEqual(ids(modified,'елка'),['a']);
assert.deepEqual(ids(modified,'семен'),['b']);
assert.deepEqual(ids(modified,'12:30'),['b']);
assert.deepEqual(ids(modified,'11:00'),['a','b']);
assert.deepEqual(ids(modified,'ёж','work'),['c']);
assert.deepEqual(ids(modified,'11:00','personal'),['b']);
assert.deepEqual(ids(modified,'null'),[]);
assert.deepEqual(ids(modified,'2026-12-11'),['a','b','c','d']);
assert.deepEqual(ids(modified,'','work'),['a','c','d']);
assert.deepEqual(modified.monthGrid(2026,12),original.monthGrid(2026,12));
assert.equal(modified.encodeEvents(entries),original.encodeEvents(entries));
console.log(JSON.stringify({kind:'candidate',candidate,baseline:'FAIL_EXPECTED',checks:11}));
"""

INDEPENDENT=r"""
import assert from 'node:assert/strict';
import {searchEvents as search} from './candidate.mjs';
const time=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
const base={id:'probe',title:'ЁЖ',note:'СЕМЁН',date:'2026-12-11',allDay:false,category:'work'};
let checks=0;
for(let n=0;n<1425;n+=15){
 const event={...base,start:time(n),end:time(n+15)};
 assert.equal(search([event],'еж').length,1);
 assert.equal(search([event],'семен').length,1);
 assert.equal(search([event],event.start).length,1);
 assert.equal(search([event],event.end).length,1);
 assert.equal(search([event],event.end,'personal').length,0);
 assert.equal(search([event],'ежx').length,0);
 checks+=6;
}
const allDay={...base,allDay:true,start:null,end:null};
assert.equal(search([allDay],'еж').length,1);
assert.equal(search([allDay],'00:00').length,0);
assert.equal(search([allDay],'null').length,0);
console.log("INDEPENDENT_CHECKS="+(checks+3));
"""
if __name__=="__main__":compose(*sys.argv[1:])
