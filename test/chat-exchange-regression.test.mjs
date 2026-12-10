import test from "node:test";
import assert from "node:assert/strict";
import {createManualChatExchange} from "../src/chat-exchange.mjs";
const baseSha="a".repeat(40),registrySha="b".repeat(40),candidateSha="c".repeat(40);
const context={project:"g-agents",branch:"feature/orchestrator-0.1",baseSha,registrySha,candidateSha};
const card={id:"CHAT-REGRESSION",project:"g-agents",baseSha,registrySha,goal:"Review synthetic arithmetic",paths:["src/x.mjs"],risk:"critical",checks:["policy","sandbox","model-smoke","adaptive-smoke","independent-regression"]};
const create=(opts={})=>createManualChatExchange({card,context,...opts});
const binding=s=>({schema:s.request().schema,requestId:s.request().requestId,taskId:card.id,candidateSha,baseSha,registrySha});
const response=s=>({...binding(s),steps:[{path:"src/x.mjs",action:"inspect",summary:"Inspect arithmetic"}]});
const outcome=s=>({...binding(s),state:"EXPERIMENT_PASSED",attempts:1,modelRequests:3});
const v2=(readCurrentContext=()=>context)=>create({protocol:2,readCurrentContext});

test("regression: sparse scope and hidden, accessor, proxy data rejected before reading",()=>{
 let touched=0;const getter={...card};Object.defineProperty(getter,"goal",{enumerable:true,get(){touched++;return card.goal}});
 const trap=new Proxy(card,{get(){touched++;throw Error("trap")}});
 for(const c of [{...card,paths:Array(1)},getter,trap,{...card,[Symbol("hidden")]:1}])assert.throws(()=>create({card:c}));
 assert.equal(touched,0);
 const s=create();const r=response(s);Object.defineProperty(r.steps[0],"summary",{enumerable:true,get(){touched++;return "x"}});
 assert.throws(()=>s.acceptPlan(r));assert.equal(touched,0);assert.equal(s.status().state,"AWAITING_CHAT");
});
test("regression: invalid nested containers, non-JSON and deceptive summaries rejected",()=>{
 const s=create(),r=response(s);
 const hidden={...r.steps[0]};Object.defineProperty(hidden,"command",{value:"x"});
 const custom=Object.assign(Object.create({inherited:true}),r.steps[0]);
 const extra=[...r.steps];extra.command="x";
 const cycle={...r.steps[0]};cycle.summary=cycle;
 for(const steps of [Array(1),extra,[hidden],[custom],[cycle],[{...r.steps[0],summary:"\u202eabc"}],[{...r.steps[0],summary:"a\u2028b"}],[{...r.steps[0],summary:"\ud800"}],[{...r.steps[0],summary:"x".repeat(33000)}]])assert.throws(()=>s.acceptPlan({...r,steps}));
 assert.equal(s.status().state,"AWAITING_CHAT");
 assert.equal(s.acceptPlan(JSON.parse(JSON.stringify(r))).executionAllowed,false);
});
test("v1 compatibility: old wire shape and result stay unchanged",()=>{
 const s=create();assert.equal(s.request().schema,1);const p=s.acceptPlan(response(s));assert.equal(Object.hasOwn(p,"planDigest"),false);
 const result=s.recordObservation(outcome(s));assert.equal(result.next,"REQUEST_INDEPENDENT_REVIEW");assert.equal(result.verified,false);assert.equal(result.releaseAllowed,false);
});
test("v2 current context required at creation and protocol cannot downgrade",()=>{
 assert.throws(()=>create({protocol:2}));assert.throws(()=>v2(()=>({...context,branch:"main"})));assert.throws(()=>v2(()=>Promise.resolve(context)));
 const s=v2();assert.throws(()=>s.acceptPlan({...response(s),schema:1}));assert.equal(s.status().state,"AWAITING_CHAT");
});
test("v2 stale candidate, base, registry or branch blocks plan irreversibly",()=>{
 for(const patch of [{candidateSha:"d".repeat(40)},{baseSha:"d".repeat(40)},{registrySha:"d".repeat(40)},{branch:"main"}]){
  let current=context;const s=v2(()=>current);current={...context,...patch};assert.throws(()=>s.acceptPlan(response(s)),/context/);assert.equal(s.status().state,"CONTEXT_BLOCKED");current=context;assert.throws(()=>s.acceptPlan(response(s)));assert.equal(s.status().executionAllowed,false);
 }
});
test("v2 digest binds result to scoped plan; missing or foreign digests never accepted",()=>{
 const s=v2(),other=v2();const p=s.acceptPlan(response(s));const q=other.acceptPlan(response(other));
 assert.match(p.planDigest,/^[a-f0-9]{64}$/);assert.notEqual(p.planDigest,q.planDigest);
 assert.throws(()=>s.recordObservation(outcome(s)));assert.throws(()=>s.recordObservation({...outcome(s),planDigest:q.planDigest}));
 assert.equal(s.status().state,"PLAN_REVIEW_REQUIRED");
 const result=s.recordObservation({...outcome(s),planDigest:p.planDigest});assert.equal(result.planDigest,p.planDigest);assert.equal(result.verified,false);assert.equal(result.releaseAllowed,false);assert.throws(()=>s.recordObservation({...outcome(s),planDigest:p.planDigest}));
});
test("v2 current context rechecked at result, failed read blocks and discards plan",()=>{
 let current=context,unavailable=false;const s=v2(()=>{if(unavailable)throw Error("offline");return current});
 const p=s.acceptPlan(response(s));unavailable=true;assert.throws(()=>s.recordObservation({...outcome(s),planDigest:p.planDigest}),/context/);
 assert.equal(s.status().state,"CONTEXT_BLOCKED");assert.equal(s.status().plan,null);assert.equal(s.status().observation,null);unavailable=false;assert.throws(()=>s.recordObservation({...outcome(s),planDigest:p.planDigest}));
});
test("v2 context reader cannot reenter transitions; cancellation remains terminal",()=>{
 let s;let calls=0;s=v2(()=>{calls++;if(s){assert.throws(()=>s.cancel());assert.throws(()=>s.acceptPlan(response(s)))}return context});
 const p=s.acceptPlan(response(s));assert.equal(calls,2);s.cancel();assert.throws(()=>s.recordObservation({...outcome(s),planDigest:p.planDigest}));assert.equal(s.status().state,"CANCELLED");
});
test("independent stress: 1000 foreign plan digests and 1000 malformed data submissions",()=>{
 const s=v2();for(let i=0;i<1000;i++)assert.throws(()=>s.acceptPlan({...response(s),steps:[{path:"src/x.mjs",action:"inspect",summary:"x",extra:i}]}));
 const p=s.acceptPlan(response(s));for(let i=0;i<1000;i++)assert.throws(()=>s.recordObservation({...outcome(s),planDigest:i.toString(16).padStart(64,"0")}));
 assert.equal(s.status().state,"PLAN_REVIEW_REQUIRED");assert.equal(s.recordObservation({...outcome(s),planDigest:p.planDigest}).verified,false);
});
