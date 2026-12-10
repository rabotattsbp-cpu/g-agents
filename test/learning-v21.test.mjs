import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {diagnoseProposal,repairInstruction} from "../src/learning-diagnostics.mjs";
import {runLearningTrialV21,freshLearningTasks} from "../src/learning-trial-v21.mjs";
import {evaluateLearningV21} from "../src/learning-v21.mjs";
import {learningTasks,LEARNING_TRAINING_SHA} from "../src/learning-v2.mjs";
import {MODEL_MANIFESTS} from "../src/engine-policy-v2.mjs";
const model="qwen3:4b-instruct",small="qwen2.5-coder:1.5b";
const p=summary=>({model,role:"Developer",kind:"untrusted-expression",summary});
test("diagnostics identify exponentiation without permitting it; accepted algebra remains exact",()=>{
 assert.equal(diagnoseProposal(p("2*(a+b)**2"),model,"2*(a+b)*(a+b)").reason,"EXPONENTIATION");
 assert.equal(diagnoseProposal(p("2*(a+b)*(a+b)"),model,"2*(a+b)*(a+b)").status,"PROVED");
 assert.equal(diagnoseProposal(p("2*a*a+b*b"),model,"2*(a+b)*(a+b)").reason,"COEFFICIENT_MISMATCH");
 assert.equal(diagnoseProposal(p("a/b"),model,"a").reason,"DIVISION_OR_MODULO");
 assert.equal(diagnoseProposal(p("999999*a*a"),model,"a").reason,"UNSAFE_INTEGER");
 assert.equal(diagnoseProposal(p("a;1"),model,"a").reason,"OUTSIDE_GRAMMAR");
 assert.equal(diagnoseProposal(null,model,"a").reason,"PROPOSAL_IDENTITY");
});
test("stress: 1000 unsupported power expressions never acquire a proof",()=>{
 for(let i=1;i<=1000;i++){const r=diagnoseProposal(p("a**"+i),model,"a");assert.equal(r.reason,"EXPONENTIATION");assert.equal(r.proof,null)}
});
test("corrected prompt is uniform and fresh suite retains exact proof plus 32 checks",async()=>{
 let attempted=0,n=0,runs=0;const diagnostic=[];
 const runner={status:()=>({attempted,remaining:6-attempted,active:false,stopped:false,maxRequestedGeneratedTokens:1536}),async proposeExpression(task){attempted++;assert.ok(task.endsWith(repairInstruction));return p(["3*(b-a)*(b-a)","(a-4)*(b+1)","5*a-3*b-8"][n++])},async proposeReview(){attempted++;return {model,role:"Inspector",kind:"untrusted-review-case",summary:"1,-2"}}};
 const sandbox={async run(code){const pairs=JSON.parse(code.match(/^const pairs=(.*?);const f=/)[1]),f=[(a,b)=>3*(b-a)*(b-a),(a,b)=>(a-4)*(b+1),(a,b)=>5*a-3*b-8][Math.floor(runs++/2)];return {ok:true,exitCode:0,reason:null,stderr:"",stdout:JSON.stringify(pairs.map(([a,b])=>f(a,b)))}}};
 const r=await runLearningTrialV21({runner,sandbox,model,suite:"fresh",onDiagnostic:x=>diagnostic.push(x)});
 assert.equal(r.requests,6);assert.equal(runs,6);assert.deepEqual(r.rows.map(x=>x.id),freshLearningTasks);assert.ok(r.rows.every(x=>x.status==="PASS"&&x.baseMatched===28&&x.reviewMatched===4));assert.ok(diagnostic.every(x=>x.reason==="NONE"&&!Object.hasOwn(x,"summary")));
});
const currentContext={candidateSha:"a".repeat(40),registrySha:"b".repeat(40)};
const training=JSON.parse(readFileSync(new URL("../fixtures/learning-v2-history.json",import.meta.url),"utf8"));
const observations=ids=>[1,2,3].flatMap(pass=>[small,model].map(m=>({...currentContext,trainingSha:LEARNING_TRAINING_SHA,model:m,manifest:MODEL_MANIFESTS[m],pass,rows:ids.map(id=>({id,status:m===model?"PASS":"FORMAL_MISMATCH",formal:m===model,baseMatched:m===model?28:0,reviewMatched:m===model?4:0})),requests:6,elapsedMs:1000,peakMiB:3000,authority:false})));
test("both suites must meet the unchanged strict threshold; no automatic promotion",()=>{
 const regression=observations(learningTasks),fresh=observations(freshLearningTasks);
 const r=evaluateLearningV21({training,regression,fresh,currentContext});assert.equal(r.decision,"REQUEST_INDEPENDENT_REVIEW");assert.equal(r.releaseAllowed,false);
 fresh[1].rows[0]={id:freshLearningTasks[0],status:"PROOF_REJECTED",formal:false,baseMatched:0,reviewMatched:0};
 assert.equal(evaluateLearningV21({training,regression,fresh,currentContext}).decision,"RETAIN_BASELINE");
 assert.throws(()=>evaluateLearningV21({training,regression,fresh:regression,currentContext}));
 assert.throws(()=>evaluateLearningV21({training,regression,fresh:fresh.slice(1),currentContext}));
});
