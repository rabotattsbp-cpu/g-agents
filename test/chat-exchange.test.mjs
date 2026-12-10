import test from "node:test";
import assert from "node:assert/strict";
import {createManualChatExchange} from "../src/chat-exchange.mjs";
const baseSha="a".repeat(40),registrySha="b".repeat(40),candidateSha="c".repeat(40);
const context={project:"g-agents",branch:"feature/orchestrator-0.1",baseSha,registrySha,candidateSha};
const card={id:"CHAT-EXCHANGE-1",project:"g-agents",baseSha,registrySha,goal:"Improve synthetic arithmetic reasoning",paths:["src/x.mjs","test/x.test.mjs"],risk:"critical",checks:["policy","sandbox","model-smoke","adaptive-smoke","independent-regression"]};
const session=()=>createManualChatExchange({card,context});
const binding=s=>({schema:1,requestId:s.request().requestId,taskId:card.id,candidateSha,baseSha,registrySha});
const response=s=>({...binding(s),steps:[{path:"src/x.mjs",action:"inspect",summary:"Inspect arithmetic grammar"},{path:"test/x.test.mjs",action:"test",summary:"Verify negative and zero operands"}]});
const result=s=>({...binding(s),state:"EXPERIMENT_FAILED",attempts:2,modelRequests:6});
test("manual plan and failed observation cycle; no execution or verification authority",()=>{
 const s=session(),q=s.request();assert.equal(q.mode,"MANUAL_CHAT_SUPERVISION");assert.equal(q.limits.paidCalls,0);
 assert.equal(s.status().state,"AWAITING_CHAT");const p=s.acceptPlan(response(s));assert.equal(p.executionAllowed,false);
 assert.equal(s.status().state,"PLAN_REVIEW_REQUIRED");assert.throws(()=>p.steps.push({}));assert.throws(()=>s.acceptPlan(response(s)));
 assert.equal(s.recordObservation(result(s)).next,"RETURN_TO_CHAT_SUPERVISOR");assert.throws(()=>s.recordObservation(result(s)));assert.equal(s.status().releaseAllowed,false);
});
test("successful observation still needs independent review",()=>{
 const s=session();s.acceptPlan(response(s));const r=s.recordObservation({...result(s),state:"EXPERIMENT_PASSED"});
 assert.equal(r.next,"REQUEST_INDEPENDENT_REVIEW");assert.equal(r.verified,false);assert.equal(r.releaseAllowed,false);
});
test("foreign nonce, stale base, candidate, registry and task rejected without state change",()=>{
 const s=session(),other=session();assert.notEqual(s.request().requestId,other.request().requestId);
 for(const patch of [{requestId:other.request().requestId},{candidateSha:baseSha},{baseSha:candidateSha},{registrySha:candidateSha},{taskId:"OTHER"},{schema:2}]){
  assert.throws(()=>s.acceptPlan({...response(s),...patch}));assert.equal(s.status().state,"AWAITING_CHAT");
 }
 s.acceptPlan(response(s));assert.throws(()=>s.recordObservation({...result(s),requestId:other.request().requestId}));
 assert.throws(()=>s.recordObservation({...result(s),modelRequests:7}));assert.equal(s.status().state,"PLAN_REVIEW_REQUIRED");
});
test("reject path expansion, commands, extra authority and malformed plans",()=>{
 const s=session();
 for(const steps of [[],Array(13).fill(response(s).steps[0]),[{path:"../secret",action:"edit",summary:"x"}],[{path:"src/x.mjs",action:"deploy",summary:"x"}],[{path:"src/x.mjs",action:"edit",summary:"x",command:"run"}],[{path:"src/x.mjs",action:"edit",summary:"x".repeat(501)}],[{path:"src/x.mjs",action:"edit",summary:"a\nb"}]])assert.throws(()=>s.acceptPlan({...response(s),steps}));
 assert.throws(()=>s.acceptPlan({...response(s),repositoryWrite:true}));
 assert.throws(()=>s.recordObservation(result(s)));assert.equal(s.status().state,"AWAITING_CHAT");
});
test("cancellation prevents all further submissions; copies immutable",()=>{
 for(const planned of [false,true]){const s=session();if(planned)s.acceptPlan(response(s));s.cancel();assert.equal(s.status().state,"CANCELLED");assert.equal(s.status().plan,null);assert.throws(()=>s.acceptPlan(response(s)));assert.throws(()=>s.recordObservation(result(s)));assert.throws(()=>s.cancel());assert.throws(()=>s.request().paths.push("extra"))}
});
test("stress: 1000 out-of-scope plans and 1000 forged successful observations",()=>{
 const s=session();for(let i=0;i<1000;i++)assert.throws(()=>s.acceptPlan({...response(s),steps:[{path:"src/foreign"+i+".mjs",action:"edit",summary:"x"}]}));
 s.acceptPlan(response(s));for(let i=0;i<1000;i++)assert.throws(()=>s.recordObservation({...result(s),state:"EXPERIMENT_PASSED",modelRequests:0,verified:true}));
 assert.equal(s.status().state,"PLAN_REVIEW_REQUIRED");
});
