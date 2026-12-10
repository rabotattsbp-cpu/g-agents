import test from "node:test";
import assert from "node:assert/strict";
import {createGitHubCIMonitor} from "../src/github-ci-monitor.mjs";
const head="a".repeat(40),base="b".repeat(40),registry="c".repeat(40),repo="owner/g-demo";
const task={id:"t",project:"g-demo",pr:1,headSha:head,baseSha:base,registrySha:registry,risk:"critical",repairs:0,requiredJobs:["7/core","7/sim"]};
const projects={"g-demo":{base:"main",workflows:[{id:7,path:".github/workflows/test.yml",jobs:["core","sim"]}]}};
const pr={number:1,state:"open",head:{repo:{full_name:repo},sha:head,ref:"feature/demo"},base:{repo:{full_name:repo},sha:base,ref:"main"}};
const run={id:12,run_attempt:1,workflow_id:7,path:".github/workflows/test.yml",head_sha:head,head_branch:"feature/demo",event:"pull_request",repository:{full_name:repo},head_repository:{full_name:repo},pull_requests:[{number:1,head:{sha:head},base:{sha:base}}],status:"completed",conclusion:"success"};
const jobs=["core","sim"].map((name,i)=>({id:i+1,name,run_id:12,run_attempt:1,head_sha:head,status:"completed",conclusion:"success"}));
function fixture(change=(x)=>x){
 let calls=[];
 const fetchImpl=async(url,opt)=>{
  assert.equal(new URL(url).origin,"https://api.github.com");assert.equal(opt.method,"GET");assert.equal(opt.redirect,"error");assert.equal(opt.credentials,"omit");assert.equal(opt.headers.Authorization,"Bearer "+"x".repeat(30));
  const path=new URL(url).pathname;calls.push(path);let data;
  if(path.includes("/contents/"))data={type:"file",path:"G_REGISTRY.md",sha:registry};
  else if(path.endsWith("/pulls/1"))data=pr;
  else if(path.endsWith("/branches/main"))data={commit:{sha:base}};
  else if(path.endsWith("/workflows/7/runs"))data={total_count:1,workflow_runs:[run]};
  else if(path.endsWith("/runs/12/attempts/1/jobs"))data={total_count:2,jobs};
  else throw Error("unexpected endpoint");
  data=change(structuredClone(data),path,calls.length);
  return new Response(JSON.stringify(data),{status:200});
 };
 return {adapter:createGitHubCIMonitor({owner:"owner",projects,token:"x".repeat(30),fetchImpl}),calls};
}
test("double read binds exact PR, workflow, attempt and registry; candidate only",async()=>{
 const {adapter,calls}=fixture();const p=await adapter.inspect(task);assert.equal(p.proposal.action,"INSPECT");assert.equal(p.requestCount,10);assert.equal(calls.length,10);
});
test("failed or running CI is diagnosis or wait, not success",async()=>{
 for(const active of [false,true]){
  const {adapter}=fixture((d,p)=>{
   if(p.endsWith("/runs")){d.workflow_runs[0].status=active?"in_progress":"completed";d.workflow_runs[0].conclusion=active?null:"failure";}
   if(p.endsWith("/jobs")){d.jobs[1].status=active?"in_progress":"completed";d.jobs[1].conclusion=active?null:"failure";}
   return d;
  });
  assert.equal((await adapter.inspect(task)).proposal.action,active?"WAIT":"DIAGNOSE");
 }
});
test("reject truncated pages, wrong identity, ambiguity, stale attempt or registry",async()=>{
 const changes=[
  (d,p)=>{if(p.endsWith("/jobs"))d.total_count=3;return d},
  (d,p)=>{if(p.endsWith("/jobs"))d.jobs[1].run_attempt=2;return d},
  (d,p)=>{if(p.endsWith("/runs"))d.total_count=2;return d},
  (d,p)=>{if(p.endsWith("/runs"))d.workflow_runs[0].head_repository.full_name="foreign/g-demo";return d},
  (d,p)=>{if(p.includes("/contents/"))d.sha="d".repeat(40);return d},
  (d,p)=>{if(p.endsWith("/jobs"))d.jobs[1].id=d.jobs[0].id;return d},
  (d,p)=>{if(p.endsWith("/jobs"))d.jobs[1].head_sha="d".repeat(40);return d}
 ];
 for(const change of changes)await assert.rejects(fixture(change).adapter.inspect(task));
});
test("second read cannot accept changed jobs or branch",async()=>{
 await assert.rejects(fixture((d,p,n)=>{if(p.endsWith("/jobs")&&n>5)d.jobs[1].conclusion="failure";return d}).adapter.inspect(task),/changed/);
 await assert.rejects(fixture((d,p,n)=>{if(p.endsWith("/branches/main")&&n>5)d.commit.sha="d".repeat(40);return d}).adapter.inspect(task),/stale/);
});
test("host policy cannot be weakened by task, invalid input does no network",async()=>{
 const {adapter,calls}=fixture();for(const t of [{...task,requiredJobs:["7/core"]},{...task,project:"../g-demo"},{...task,risk:"unknown"}])await assert.rejects(adapter.inspect(t));assert.equal(calls.length,0);
});
test("busy guard and recovery after error",async()=>{
 const {adapter}=fixture();const a=adapter.inspect(task);await assert.rejects(adapter.inspect(task),/busy/);await a;assert.equal((await adapter.inspect(task)).proposal.action,"INSPECT");
});
test("stress: 100 malformed job snapshots fail closed",async()=>{
 for(let i=0;i<100;i++)await assert.rejects(fixture((d,p)=>{if(p.endsWith("/jobs"))d.jobs[1].run_id=1000+i;return d}).adapter.inspect(task));
});
