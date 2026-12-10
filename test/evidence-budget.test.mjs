import test from "node:test";
import assert from "node:assert/strict";
import {createGitHubEvidence} from "../src/github-evidence.mjs";
import {createExecutionBudget} from "../src/execution-budget.mjs";
const headSha="a".repeat(40),baseSha="b".repeat(40),repo="owner/g-agents";
const task={project:"g-agents",pr:1,headSha,baseSha,checks:["ci"]};
const policy={owner:"owner",projects:{"g-agents":{base:"main",checks:{ci:{workflowId:7,path:".github/workflows/verify.yml",jobs:["verify (1)","verify (2)"]}}}}};
function fixture({stale=false,fail=false,duplicate=false,wrongPR=false,wrongWorkflow=false,rate=false,incomplete=false}={}){
 let prReads=0;const calls=[];
 const run={id:10,run_attempt:1,workflow_id:wrongWorkflow?8:7,path:".github/workflows/verify.yml",head_sha:headSha,event:"pull_request",status:"completed",conclusion:"success",pull_requests:[{number:wrongPR?2:1,head:{sha:headSha},base:{sha:baseSha}}]};
 const fetchImpl=async(url,options)=>{
  calls.push(url);assert.equal(options.method,"GET");assert.equal(options.redirect,"error");assert.equal(options.credentials,"omit");assert.ok(url.startsWith("https://api.github.com/repos/"+repo+"/"));
  let x;
  if(url.endsWith("/pulls/1")){prReads++;x={number:1,state:"open",base:{ref:"main",sha:baseSha,repo:{full_name:repo}},head:{ref:"experimental",sha:stale&&prReads>1?"c".repeat(40):headSha,repo:{full_name:repo}}}}
  else if(url.endsWith("/branches/main"))x={commit:{sha:baseSha}};
  else if(url.includes("/workflows/7/runs?"))x={workflow_runs:duplicate?[run,{...run,run_attempt:2}]:[run]};
  else if(url.includes("/attempts/1/jobs?"))x={total_count:incomplete?3:2,jobs:["verify (1)","verify (2)"].map((name,i)=>({name,run_id:10,status:"completed",conclusion:fail&&i===1?"failure":"success"}))};
  else throw Error("unexpected request");
  return new Response(JSON.stringify(x),{status:rate?429:200})
 };
 return {collector:createGitHubEvidence({...policy,fetchImpl}),calls}
}
test("candidate evidence bound to PR and exact successful job names",async()=>{const {collector,calls}=fixture();const x=await collector.collect(task);assert.deepEqual(x.evidence,[{check:"ci",headSha,result:"success",runId:"10"}]);assert.equal(x.requestCount,calls.length);assert.equal(x.independent,undefined)});
test("stale PR, partial job pagination, and rate limit fail closed",async()=>{for(const opts of [{stale:true},{incomplete:true},{rate:true}])await assert.rejects(fixture(opts).collector.collect(task))});
test("failed job, foreign PR or wrong workflow never count",async()=>{for(const opts of [{fail:true},{wrongPR:true},{wrongWorkflow:true}])assert.deepEqual((await fixture(opts).collector.collect(task)).evidence,[])});
test("repeated run attempts cannot inflate evidence",async()=>{assert.equal((await fixture({duplicate:true}).collector.collect(task)).evidence.length,1)});
test("unknown project and check do not issue requests",async()=>{const {collector,calls}=fixture();await assert.rejects(collector.collect({...task,project:"g-other"}));await assert.rejects(collector.collect({...task,checks:["unknown"]}));assert.equal(calls.length,0)});
test("budget counts failed attempts and does not retry",async()=>{let calls=0;const b=createExecutionBudget({executor:{async step(){calls++;throw Error("failed")}},maxSteps:2});await assert.rejects(b.step("T"));await assert.rejects(b.step("T"));await assert.rejects(b.step("T"),/budget/);assert.equal(calls,2);assert.equal(b.status().remaining,0)});
test("budget rejects concurrent calls and stops future steps",async()=>{let finish;const b=createExecutionBudget({executor:{step:()=>new Promise(r=>{finish=r})}});const p=b.step("T");await assert.rejects(b.step("T"),/active/);b.stop();finish("done");assert.equal(await p,"done");await assert.rejects(b.step("T"),/stopped/);assert.equal(b.status().attempted,1)});
test("stress: 1000 rejected steps never reach executor",async()=>{let calls=0;const b=createExecutionBudget({executor:{async step(){calls++}},maxSteps:1});await b.step("T");for(let i=0;i<1000;i++)await assert.rejects(b.step("T"));assert.equal(calls,1)});
