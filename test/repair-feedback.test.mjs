import test from "node:test";
import assert from "node:assert/strict";
import {runRepairFeedbackBenchmark} from "../src/repair-feedback.mjs";
import {normalizeExpression} from "../src/code-pipeline.mjs";
const good=["(a-b)*(a-b)","a*a-2*b*b+1","3*a+2*b-5"];
const bad=["a*a-b*b","(a-2*b)*(a-2*b)+1","3*(a+2*b)-5"];
const refs=[(a,b)=>(a-b)*(a-b),(a,b)=>a*a-2*b*b+1,(a,b)=>3*a+2*b-5,(a,b)=>a*a-b*b,(a,b)=>(a-2*b)*(a-2*b)+1,(a,b)=>3*(a+2*b)-5];
const canonical=[...good,...bad].map(normalizeExpression);
function fixture({wrong=false,unsafe=false,infra=false,badReplay=false}={}){
 const prompts=[];let runs=0,created=0;
 function createRunner(){let n=0;return {async proposeExpression(task){prompts.push(task);const j=n++;return {role:"Developer",kind:"untrusted-expression",summary:unsafe?"process.exit()":(wrong?bad:good)[j]}},status(){return {attempted:n,generatedTokens:n*8,promptTokens:n*20}}}}
 function createSandbox(){const id=created++;return {async run(code,limits){runs++;if(infra)throw Error("sandbox infrastructure failure");assert.deepEqual(limits,{timeoutMs:10000,outputBytes:1024});const pairs=JSON.parse(code.slice("const pairs=".length,code.indexOf(";const f=")));const expression=code.slice(code.indexOf(";const f=(a,b)=>(")+";const f=(a,b)=>(".length,code.indexOf(");console.log"));const j=canonical.indexOf(expression);assert.ok(j>=0,expression);return {ok:true,exitCode:0,reason:null,stderr:"",stdout:JSON.stringify(pairs.map(([a,b])=>refs[j](a,b)+(badReplay&&id>0&&pairs.length===4?1:0)))}}}}
 return {createRunner,createSandbox,prompts,runs:()=>runs}
}
test("paired feedback differs only by one independently measured non-holdout example",async()=>{const f=fixture(),r=await runRepairFeedbackBenchmark({...f,pass:1});assert.deepEqual(r.order,["counts","counterexample"]);assert.equal(r.counts.solved,3);assert.equal(r.counterexample.solved,3);assert.equal(r.counterexample.matched,36);assert.equal(r.counterexample.replayMatched,12);assert.equal(f.runs(),18);for(let i=0;i<3;i++){assert.equal(f.prompts[i+3].split(" Measured counterexample")[0],f.prompts[i]);assert.ok(f.prompts[i+3].includes(i===1?'"a":-2,"b":4':'"a":3,"b":2'));assert.ok(!f.prompts[i+3].includes("1234"));assert.ok(!f.prompts[i].includes("counterexample"))}assert.ok(f.prompts[3].includes('"actual":5,"expected":1'));assert.ok(f.prompts[4].includes('"actual":101,"expected":-27'));assert.ok(f.prompts[5].includes('"actual":16,"expected":8'));assert.equal(r.counts.budget.attempted,3);assert.equal(r.counterexample.budget.attempted,3)});
test("counterbalanced order and unchanged wrong solutions fail",async()=>{const f=fixture({wrong:true}),r=await runRepairFeedbackBenchmark({...f,pass:2});assert.deepEqual(r.order,["counterexample","counts"]);assert.equal(r.counts.solved,0);assert.equal(r.counterexample.solved,0);assert.equal(r.delta,0)});
test("hidden pass cannot override failed diagnostic replay",async()=>{const r=await runRepairFeedbackBenchmark({...fixture({badReplay:true}),pass:3});assert.equal(r.counts.matched,36);assert.equal(r.counts.replayMatched,0);assert.equal(r.counts.solved,0)});
test("unsafe responses fail without executing candidate code",async()=>{const f=fixture({unsafe:true}),r=await runRepairFeedbackBenchmark({...f,pass:4});assert.equal(f.runs(),6);assert.ok(r.counts.rows.every(x=>x.status==="GRAMMAR_REJECTED"));assert.equal(r.counterexample.solved,0)});
test("infrastructure failures and invalid pass abort",async()=>{await assert.rejects(runRepairFeedbackBenchmark({...fixture({infra:true}),pass:1}),/infrastructure/);await assert.rejects(runRepairFeedbackBenchmark({...fixture(),pass:0}),/configuration/)});
test("shared runner object cannot reset budget",async()=>{const f=fixture(),r=f.createRunner();await assert.rejects(runRepairFeedbackBenchmark({...f,createRunner:()=>r,pass:1}),/fresh repair adapters/)});
