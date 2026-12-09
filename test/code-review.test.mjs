import test from "node:test";
import assert from "node:assert/strict";
import {parseReviewCase,runReviewedCodeExperiment} from "../src/code-review.mjs";
function fixture({review="-8,3",badFirst=false,badSecond=false,wrongRole=false}={}){
 let calls=0;const sequence=[];
 const runner={async propose(role){sequence.push(role);return {role,kind:"untrusted-proposal",summary:"plan"}},async proposeExpression(){sequence.push("Developer");return {role:"Developer",kind:"untrusted-expression",summary:"a+b"}},async proposeReview(){sequence.push("Inspector");return {role:wrongRole?"Developer":"Inspector",kind:"untrusted-review-case",summary:review}}};
 const sandbox={async run(code,limits){calls++;sequence.push("Sandbox");assert.deepEqual(limits,{timeoutMs:10000,outputBytes:1024});const pairs=JSON.parse(code.slice("const pairs=".length,code.indexOf(";const f=")));const wrong=calls===1?badFirst:badSecond;return {ok:true,reason:null,exitCode:0,stderr:"",stdout:JSON.stringify(pairs.map(([a,b])=>a+b+(wrong?1:0)))}}};
 return {runner,sandbox,sequence,count:()=>calls}
}
test("Inspector case is bounded data, never a command or verdict",()=>{assert.deepEqual(parseReviewCase("-8,3"),[-8,3]);for(const x of ["PASS","1,2,3","1,2;","1e2,3","9999999,1","1, 2","1,2\nextra","1,2\n",null])assert.throws(()=>parseReviewCase(x))});
test("all baseline checks plus separate Inspector-driven tests required",async()=>{const f=fixture(),r=await runReviewedCodeExperiment(f);assert.equal(r.state,"EXPERIMENT_PASSED");assert.equal(r.evidence.matched,23);assert.equal(r.review.matched,4);assert.deepEqual(f.sequence,["Director","Developer","Sandbox","Inspector","Sandbox"]);assert.notEqual(r.review.codeHash,r.evidence.codeHash)});
test("a successful followup cannot erase a failing original test suite",async()=>{const r=await runReviewedCodeExperiment(fixture({badFirst:true}));assert.equal(r.state,"EXPERIMENT_FAILED");assert.equal(r.evidence.passed,false);assert.equal(r.review.passed,true)});
test("a failing followup blocks previously successful baseline",async()=>{const r=await runReviewedCodeExperiment(fixture({badSecond:true}));assert.equal(r.state,"EXPERIMENT_FAILED");assert.equal(r.evidence.passed,true);assert.equal(r.review.passed,false)});
test("invalid inspector identity or command stops before second sandbox",async()=>{for(const opts of [{review:"release main"},{wrongRole:true}]){const f=fixture(opts);await assert.rejects(runReviewedCodeExperiment(f));assert.equal(f.count(),1)}});
test("stress: 1000 forged review commands rejected",()=>{for(let i=0;i<1000;i++)assert.throws(()=>parseReviewCase("PASS "+i))});
