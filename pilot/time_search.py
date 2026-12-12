"""Second supervised task: add HH:MM search on a disposable Calendar snapshot."""
import json
FIELDS=frozenset(("start","end","title","note","date","category"))
PROMPT=("A Calendar search currently matches event titles, notes, dates and category labels, "
        "but not event times. An event object has id, title, note, date, start, end, allDay and category. "
        "To let users search by either beginning or finishing time in HH:MM format, "
        "choose exactly two distinct existing field names. Return JSON with keys first and second only.")
SCHEMA={"type":"object","properties":{"first":{"type":"string"},"second":{"type":"string"}},"required":["first","second"],"additionalProperties":False}
def validate(proposal):
    return (type(proposal) is dict and set(proposal)=={"first","second"}
            and all(type(proposal[k]) is str and proposal[k] in FIELDS for k in ("first","second"))
            and proposal["first"]!=proposal["second"])
def parse(content):
    from .infer import exact_pairs
    if not isinstance(content,str) or len(content.encode("utf-8"))>4096:
        raise ValueError("invalid field proposal size")
    proposal=json.loads(content,object_pairs_hook=exact_pairs)
    if not validate(proposal):raise ValueError("invalid field proposal")
    return proposal
OLD='[e.title,e.note,e.date,e.endDate??"",e.repeatUntil??"",REPEATS[e.repeat??"none"],CATEGORIES[e.category]]'
def patch(proposal):
    if not validate(proposal):raise ValueError("invalid field proposal")
    return OLD[:-1]+''.join(',e.'+proposal[k]+'??""' for k in ("first","second"))+']'
DRIVER=r"""
import fs from 'node:fs';
import assert from 'node:assert/strict';
const before=fs.readFileSync('core.mjs','utf8');
const proposal=JSON.parse(fs.readFileSync('proposal.json','utf8'));
const allowed=['start','end','title','note','date','category'];
assert.deepEqual(Object.keys(proposal).sort(),['first','second']);
assert.ok(allowed.includes(proposal.first)&&allowed.includes(proposal.second)&&proposal.first!==proposal.second);
const old='[e.title,e.note,e.date,e.endDate??"",e.repeatUntil??"",REPEATS[e.repeat??"none"],CATEGORIES[e.category]]';
assert.equal(before.split(old).length,2);
const replacement=old.slice(0,-1)+[proposal.first,proposal.second].map(k=>',e.'+k+'??""').join('')+']';
const candidate=before.replace(old,replacement);
fs.writeFileSync('candidate.mjs',candidate);
const original=await import('./core.mjs');
const modified=await import('./candidate.mjs');
const base={date:'2026-12-11',start:'10:00',end:'11:00',note:'',allDay:false,category:'work'};
const entries=[
 {...base,id:'a',title:'План'},
 {...base,id:'b',title:'Встреча',start:'11:00',end:'12:30',category:'personal'},
 {...base,id:'c',title:'Отпуск',allDay:true,start:null,end:null},
 {...base,id:'d',title:'Учёба',start:'08:15',end:'09:45',note:'конспект'}
];
const ids=(api,q,c='all')=>api.searchEvents(entries,q,c).map(e=>e.id).sort();
assert.deepEqual(ids(original,'12:30'),[]);
assert.deepEqual(ids(modified,'12:30'),['b']);
assert.deepEqual(ids(modified,'10:00'),['a']);
assert.deepEqual(ids(modified,'11:00'),['a','b']);
assert.deepEqual(ids(modified,'09:45'),['d']);
assert.deepEqual(ids(modified,' 08:15 '),['d']);
assert.deepEqual(ids(modified,'11:00','personal'),['b']);
assert.deepEqual(ids(modified,'12:30','work'),[]);
assert.deepEqual(ids(modified,'конспект'),['d']);
assert.deepEqual(ids(modified,'отпуск'),['c']);
assert.deepEqual(ids(modified,'null'),[]);
assert.deepEqual(ids(modified,'2026-12-11'),['a','b','c','d']);
assert.deepEqual(ids(modified,'','work'),['a','c','d']);
assert.deepEqual(ids(modified,'нет совпадения'),[]);
assert.deepEqual(modified.monthGrid(2026,12),original.monthGrid(2026,12));
console.log(JSON.stringify({kind:'candidate',candidate,baseline:'FAIL_EXPECTED',checks:14}));
"""

INDEPENDENT=r"""
import assert from 'node:assert/strict';
import {searchEvents as search} from './candidate.mjs';
import {searchEvents as oldSearch} from './core.mjs';
const time=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+String(n%60).padStart(2,'0');
const base={id:'probe',title:'Событие',note:'',date:'2026-12-11',allDay:false,category:'work'};
let checks=0;
for(let n=0;n<1425;n+=15){
 const event={...base,start:time(n),end:time(n+15)};
 assert.equal(oldSearch([event],event.start).length,0);
 assert.equal(search([event],event.start,'work').length,1);
 assert.equal(search([event],event.end).length,1);
 assert.equal(search([event],event.end,'personal').length,0);
 checks+=4;
}
const allDay={...base,allDay:true,start:null,end:null};
assert.equal(search([allDay],'null').length,0);
assert.equal(search([allDay],'00:00').length,0);
console.log("INDEPENDENT_CHECKS="+(checks+2));
"""
