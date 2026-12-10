import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {deriveLearningPolicy,evaluateLearningPolicy,learningTasks,LEARNING_TRAINING_SHA} from "../src/learning-v2.mjs";
import {MODEL_MANIFESTS} from "../src/engine-policy-v2.mjs";
import {runLearningTrial} from "../src/learning-trial.mjs";
const candidateSha="a".repeat(40),registrySha="b".repeat(40),currentContext={candidateSha,registrySha},small="qwen2.5-coder:1.5b",large="qwen3:4b-instruct";
const training=JSON.parse(readFileSync(new URL("../fixtures/learning-v2-history.json",import.meta.url),"utf8"));
const policy=()=>deriveLearningPolicy({training,...currentContext});
function observations(){
 return [1,2,3].flatMap(pass=>[small,large].map(model=>({candidateSha,registrySha,trainingSha:LEARNING_TRAINING_SHA,model,manifest:MODEL_MANIFESTS[model],pass,rows:learningTasks.map(id=>({id,status:model===large?"PASS":"FORMAL_MISMATCH",formal:model===large,baseMatched:model===large?28:0,reviewMatched:model===large?4:0})),requests:6,elapsedMs:1000,peakMiB:2000,authority:false})));
}
test("historical exact paired scores select direct candidate without automatic promotion",()=>{
 const p=policy();assert.equal(p.strategy,"DIRECT_FORMAL_REPAIR");assert.equal(p.training.baseline,0);assert.equal(p.training.candidate,9);assert.equal(p.verified,false);assert.equal(p.automaticPromotion,false);
 assert.equal(deriveLearningPolicy({training:training.map(x=>({...x,direct:3,guided:3,combined:3})),...currentContext}).strategy,"NO_CANDIDATE");
});
test("learning gate requires three complete pairs, current identity and all heldout tasks",()=>{
 const o=observations(),p=policy(),r=evaluateLearningPolicy({policy:p,observations:o,currentContext});assert.equal(r.decision,"REQUEST_INDEPENDENT_REVIEW");assert.equal(r.candidate,9);assert.equal(r.releaseAllowed,false);
 for(const bad of [o.slice(1),[...o.slice(0,5),o[0]],o.map(x=>({...x,registrySha:"c".repeat(40)})),o.map(x=>({...x,manifest:"f".repeat(64)}))])assert.throws(()=>evaluateLearningPolicy({policy:p,observations:bad,currentContext}));
 assert.throws(()=>evaluateLearningPolicy({policy:p,observations:o,currentContext:{...currentContext,registrySha:"c".repeat(40)}}));
});
test("no gain, regression, memory excess, infrastructure failure or partial success never qualify",()=>{
 const p=policy();
 for(const change of [
  o=>{o[1].rows[0]={id:learningTasks[0],status:"FORMAL_MISMATCH",formal:false,baseMatched:0,reviewMatched:0}},
  o=>{o[1].peakMiB=4097},
  o=>{o[0].rows[0].status="MODEL_REJECTED"},
  o=>{for(const x of o)for(const r of x.rows)Object.assign(r,{status:"PASS",formal:true,baseMatched:28,reviewMatched:4})}
 ]){const o=observations();change(o);assert.equal(evaluateLearningPolicy({policy:p,observations:o,currentContext}).decision,"RETAIN_BASELINE")}
});
test("malformed evidence and 1000 stale training identities fail closed",()=>{
 for(let i=0;i<1000;i++)assert.throws(()=>deriveLearningPolicy({training:training.map(x=>({...x,candidateSha:i.toString(16).padStart(40,"0")})),...currentContext}));
 const o=observations();o[1].rows[0].baseMatched=27;assert.throws(()=>evaluateLearningPolicy({policy:policy(),observations:o,currentContext}));
 const bad=observations();bad[0].rows[0].baseMatched=1;assert.throws(()=>evaluateLearningPolicy({policy:policy(),observations:bad,currentContext}));
});
test("trial uses six calls and does not execute false polynomial proposals",async()=>{
 let attempted=0,runs=0;
 const runner={status:()=>({attempted,remaining:6-attempted,active:false,stopped:false,maxRequestedGeneratedTokens:1536}),async proposeExpression(){attempted++;return {model:small,role:"Developer",kind:"untrusted-expression",summary:"0"}},async proposeReview(){attempted++;return {model:small,role:"Inspector",kind:"untrusted-review-case",summary:"1,-2"}}};
 const r=await runLearningTrial({runner,sandbox:{async run(){runs++;throw Error("must not execute")}},model:small});
 assert.equal(r.requests,6);assert.equal(runs,0);assert.ok(r.rows.every(x=>x.status==="FORMAL_MISMATCH"));
});
test("trial requires formal proof plus both sandbox checks; actual model still separate",async()=>{
 let attempted=0,n=0,runs=0;
 const runner={status:()=>({attempted,remaining:6-attempted,active:false,stopped:false,maxRequestedGeneratedTokens:1536}),async proposeExpression(){attempted++;return {model:large,role:"Developer",kind:"untrusted-expression",summary:["2*(a+b)*(a+b)","(a+2)*(b-3)","2*a-4*b+9"][n++]}},async proposeReview(){attempted++;return {model:large,role:"Inspector",kind:"untrusted-review-case",summary:"1,-2"}}};
 const sandbox={async run(code){const pairs=JSON.parse(code.match(/^const pairs=(.*?);const f=/)[1]),f=[(a,b)=>2*(a+b)*(a+b),(a,b)=>(a+2)*(b-3),(a,b)=>2*a-4*b+9][Math.floor(runs++/2)];return {ok:true,exitCode:0,reason:null,stderr:"",stdout:JSON.stringify(pairs.map(([a,b])=>f(a,b)))}}};
 const r=await runLearningTrial({runner,sandbox,model:large});assert.equal(runs,6);assert.ok(r.rows.every(x=>x.status==="PASS"&&x.baseMatched===28&&x.reviewMatched===4));
});
