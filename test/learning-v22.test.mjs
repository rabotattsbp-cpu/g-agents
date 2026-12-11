import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runLearningTrialV22,adaptiveFreshTasks} from "../src/learning-trial-v22.mjs";
import {repairFeedback} from "../src/learning-feedback.mjs";
import {evaluateLearningV22} from "../src/learning-v22.mjs";
import {learningTasks,LEARNING_TRAINING_SHA} from "../src/learning-v2.mjs";
import {MODEL_MANIFESTS} from "../src/engine-policy-v2.mjs";
const small="qwen2.5-coder:1.5b",model="qwen3:4b-instruct";
test("adaptive retry only after recognized formal failure, never leaks reference or arbitrary text",()=>{
 assert.match(repairFeedback({status:"PROOF_REJECTED",reason:"EXPONENTIATION"}),/explicit multiplication/);
 assert.equal(repairFeedback({status:"PROVED",reason:"EXPONENTIATION"}),null);
 assert.equal(repairFeedback({status:"MODEL_REJECTED",reason:"EXPONENTIATION"}),null);
 for(let i=0;i<1000;i++)assert.equal(repairFeedback({status:"PROOF_REJECTED",reason:"arbitrary "+i}),null);
});
test("direct successes retained, square rejection gets one targeted retry, all sandbox checks preserved",async()=>{
 let attempted=0,n=0,runs=0;const prompts=[],diag=[];
 const runner={status:()=>({attempted,remaining:9-attempted,active:false,stopped:false,maxRequestedGeneratedTokens:2304}),async proposeExpression(s){attempted++;prompts.push(s);return {model,role:"Developer",kind:"untrusted-expression",summary:["2*(a+b)**2","2*(a+b)*(a+b)","(a+2)*(b-3)","2*a-4*b+9"][n++]}},async proposeReview(){attempted++;return {model,role:"Inspector",kind:"untrusted-review-case",summary:"1,-2"}}};
 const sandbox={async run(code){const pairs=JSON.parse(code.match(/^const pairs=(.*?);const f=/)[1]),f=[(a,b)=>2*(a+b)*(a+b),(a,b)=>(a+2)*(b-3),(a,b)=>2*a-4*b+9][Math.floor(runs++/2)];assert.equal(pairs.length,runs%2===1?28:4);return {ok:true,exitCode:0,reason:null,stderr:"",stdout:JSON.stringify(pairs.map(([a,b])=>f(a,b)))}}};
 const r=await runLearningTrialV22({runner,sandbox,model,onDiagnostic:x=>diag.push(x)});
 assert.equal(r.requests,7);assert.equal(runs,6);assert.ok(r.rows.every(x=>x.status==="PASS"&&x.baseMatched===28&&x.reviewMatched===4));assert.deepEqual(r.rows.map(x=>x.retried),[true,false,false]);assert.match(prompts[1],/not \*\*/);assert.ok(!prompts[1].includes("2*(a+b)*(a+b)"));assert.equal(diag.length,4);
});
test("failed candidates never run and no more than one retry per task",async()=>{
 let attempted=0,runs=0;
 const runner={status:()=>({attempted,remaining:9-attempted,active:false,stopped:false,maxRequestedGeneratedTokens:2304}),async proposeExpression(){attempted++;return {model,role:"Developer",kind:"untrusted-expression",summary:"a**2"}},async proposeReview(){attempted++;return {model,role:"Inspector",kind:"untrusted-review-case",summary:"1,-2"}}};
 const r=await runLearningTrialV22({runner,sandbox:{async run(){runs++;throw Error("must not execute")}},model});
 assert.equal(r.requests,9);assert.equal(runs,0);assert.ok(r.rows.every(x=>x.retried&&x.status==="PROOF_REJECTED"));
});
const currentContext={candidateSha:"a".repeat(40),registrySha:"b".repeat(40)},training=JSON.parse(readFileSync(new URL("../fixtures/learning-v2-history.json",import.meta.url),"utf8"));
const ok=id=>({id,status:"PASS",formal:true,baseMatched:28,reviewMatched:4,firstStatus:"PROVED",firstReason:"NONE",retried:false});
const bad=id=>({id,status:"FORMAL_MISMATCH",formal:false,baseMatched:0,reviewMatched:0,firstStatus:"FORMAL_MISMATCH",firstReason:"COEFFICIENT_MISMATCH",retried:true});
function observations(ids,prior){return [1,2,3].flatMap(pass=>[small,model].map(m=>{const rows=ids.map(id=>m===model||id===prior?ok(id):bad(id));return {...currentContext,trainingSha:LEARNING_TRAINING_SHA,model:m,manifest:MODEL_MANIFESTS[m],pass,rows,requests:6+rows.filter(r=>r.retried).length,elapsedMs:1000,peakMiB:3000,authority:false}}))}
const data=()=>({training,currentContext,regression:observations(learningTasks,"repair-shifted-product"),fresh:observations(adaptiveFreshTasks,"fresh-scaled-difference")});
test("both suites require 9/9, strict gain, and preservation of historical cases on both models",()=>{
 const a=data();assert.equal(evaluateLearningV22(a).decision,"REQUEST_INDEPENDENT_REVIEW");
 a.regression[0].rows[1]=bad(learningTasks[1]);a.regression[0].requests++;
 const r=evaluateLearningV22(a);assert.equal(r.decision,"RETAIN_BASELINE");assert.equal(r.regression.lost.length,1);
 const b=data();b.fresh[1].rows[0]=bad(adaptiveFreshTasks[0]);b.fresh[1].requests++;assert.equal(evaluateLearningV22(b).decision,"RETAIN_BASELINE");
});
test("gate blocks forged accounting, missing pairs, stale registry and invalid proof status",()=>{
 for(const change of [a=>a.regression[0].requests=6,a=>a.fresh.pop(),a=>a.fresh[0].registrySha="c".repeat(40),a=>a.regression[1].rows[0].formal=false,a=>a.fresh[0].rows[0].retried=true]){const a=data();change(a);assert.throws(()=>evaluateLearningV22(a))}
});

test("coefficient repair uses independent decomposition without answer leakage",()=>{const feedback=repairFeedback({status:"FORMAL_MISMATCH",reason:"COEFFICIENT_MISMATCH",proof:{canonical:"SECRET_REFERENCE"},summary:"SECRET_OUTPUT"});assert.match(feedback,/Rebuild from the requirement/);assert.match(feedback,/zero and unit inputs/);assert.ok(!feedback.includes("SECRET"));assert.equal(repairFeedback({status:"PROVED",reason:"COEFFICIENT_MISMATCH"}),null);});
