import test from "node:test";
import assert from "node:assert/strict";
import {createCIMonitor} from "../src/ci-monitor.mjs";
const monitor=createCIMonitor({projects:["g-alarm","g-agents"]});
const task={id:"t1",project:"g-alarm",headSha:"a".repeat(40),baseSha:"b".repeat(40),registrySha:"c".repeat(40),risk:"critical",requiredJobs:["1/core","1/simulator"],repairs:0};
const job=(name,conclusion="success")=>({name,status:"completed",conclusion});
const run=(id,jobs,conclusion="success",workflowId=1)=>({id,workflowId,attempt:1,totalJobs:jobs.length,headSha:task.headSha,baseSha:task.baseSha,status:"completed",conclusion,jobs});
const observation=(runs=[run(1,[job("core"),job("simulator")])])=>({project:task.project,headSha:task.headSha,baseSha:task.baseSha,registrySha:task.registrySha,runs});
test("success requests independent inspection, never merge or verified",()=>{const p=monitor.decide(task,observation());assert.equal(p.action,"INSPECT");assert.equal(p.kind,"untrusted-action-proposal");assert.equal(p.headSha,task.headSha);assert.ok(Object.isFrozen(p));});
test("running CI cannot be duplicated even with failed completed job",()=>{const r={...run(2,[],"success",2),status:"in_progress",conclusion:null};assert.equal(monitor.decide(task,observation([run(1,[job("core","failure")],"failure"),r])).action,"WAIT");});
test("failed job requests diagnosis with bounded attempts",()=>{const o=observation([run(1,[job("core"),job("simulator","failure")],"failure")]);const p=monitor.decide(task,o);assert.equal(p.action,"DIAGNOSE");assert.deepEqual(p.failedJobs,[{name:"simulator",workflowId:1,runId:1,attempt:1}]);assert.equal(monitor.decide({...task,repairs:2},o).action,"BLOCKED");});
test("stale, missing, ambiguous and non-success evidence fail closed",()=>{for(const o of [null,{...observation(),headSha:"d".repeat(40)},{...observation(),registrySha:"d".repeat(40)},observation([]),observation([run(1,[job("core")])]),observation([run(1,[job("core"),job("simulator","skipped")])]),observation([run(1,[job("core"),job("simulator")],"cancelled")]),observation([run(1,[job("core"),job("core"),job("simulator")])]),observation([run(1,[job("core")]),run(1,[job("simulator")])])])assert.equal(monitor.decide(task,o).action,"BLOCKED");});
test("queue prioritizes risk and rejects duplicate task IDs",()=>{const entries=[{task:{...task,id:"low",risk:"small",project:"g-agents"},observation:{...observation(),project:"g-agents"}},{task,observation:observation()}];assert.deepEqual(monitor.queue(entries).map(p=>p.taskId),["t1","low"]);assert.throws(()=>monitor.queue([entries[1],entries[1]]));});
test("unapproved tasks, invalid SHA, limits and unknown risk rejected",()=>{for(const patch of [{project:"g-unknown"},{headSha:"x"},{risk:"unknown"},{repairs:3},{requiredJobs:[]}])assert.throws(()=>monitor.decide({...task,...patch},observation()));assert.throws(()=>createCIMonitor({projects:["g-alarm"],maxRepairs:4}));});
test("stress: 100 bounded tasks and 1000 stale observations never authorize actions",()=>{const entries=Array.from({length:100},(_,i)=>{const headSha=(i+1).toString(16).padStart(40,"0");return {task:{...task,id:"task-"+i,headSha},observation:{...observation(),headSha,runs:[{...run(1,[job("core"),job("simulator")]),headSha}]}}});assert.equal(monitor.queue(entries).length,100);assert.throws(()=>monitor.queue([...entries,entries[0]]));for(let i=0;i<1000;i++)assert.equal(monitor.decide(task,{...observation(),baseSha:i.toString(16).padStart(40,"0")}).action,"BLOCKED");});

test("sparse arrays cannot omit required jobs or bypass queue validation",()=>{
 const hole=Array(1);
 assert.throws(()=>monitor.decide({...task,requiredJobs:hole},observation()));
 assert.throws(()=>createCIMonitor({projects:hole}));
 assert.throws(()=>monitor.queue(hole));
 assert.equal(monitor.decide(task,observation(hole)).action,"BLOCKED");
 assert.equal(monitor.decide(task,observation([run(1,hole)])).action,"BLOCKED");
});
test("successful run with contradictory failed jobs cannot request inspection",()=>{
 for(const conclusion of ["failure","cancelled","timed_out","action_required","stale","startup_failure"]){
  const o=observation([run(1,[job("core"),job("simulator"),job("extra",conclusion)])]);
  assert.equal(monitor.decide(task,o).action,"BLOCKED");
 }
});
test("active run validates partial job evidence before waiting",()=>{
 const active=jobs=>({...run(2,jobs),status:"in_progress",conclusion:null});
 const partial={name:"core",status:"in_progress",conclusion:null};
 assert.equal(monitor.decide(task,observation([active([partial])])).action,"WAIT");
 for(const jobs of [[null],[{...partial,conclusion:"success"}],[partial,partial],[{...partial,name:" "}],[{...partial,status:"unknown"}],[{...partial,status:"completed",conclusion:null}]]){
  assert.equal(monitor.decide(task,observation([active(jobs)])).action,"BLOCKED");
 }
});
test("blank and whitespace padded job identities rejected",()=>{
 for(const n of [""," ","1/ core","1/core ","1/","1/co\nre"])assert.throws(()=>monitor.decide({...task,requiredJobs:[n]},observation()));
 assert.equal(monitor.decide(task,observation([run(1,[job("core"),job("simulator"),job(" ")])])).action,"BLOCKED");
});

test("workflow identity prevents wrong workflow satisfying required job names",()=>{
 assert.equal(monitor.decide(task,observation([run(2,[job("core"),job("simulator")],"success",2)])).action,"BLOCKED");
 const both={...task,requiredJobs:["1/core","2/core"]};
 assert.equal(monitor.decide(both,observation([run(1,[job("core")]),run(2,[job("core")],"success",2)])).action,"INSPECT");
 assert.equal(monitor.decide(task,observation([run(1,[job("core")]),run(2,[job("simulator")])])).action,"BLOCKED");
});
test("incomplete or invalid attempt evidence cannot reach inspection",()=>{
 for(const patch of [{totalJobs:3},{totalJobs:0},{attempt:0},{attempt:"1"},{workflowId:0},{workflowId:"1"}]){
  assert.equal(monitor.decide(task,observation([{...run(1,[job("core"),job("simulator")]),...patch}])).action,"BLOCKED");
 }
});
test("risk type coercion and duplicate candidate aliases rejected",()=>{
 for(const risk of [["critical"],{toString:()=>"critical"}])assert.throws(()=>monitor.decide({...task,risk},observation()));
 assert.throws(()=>monitor.queue([{task,observation:observation()},{task:{...task,id:"alias"},observation:observation()}]),/duplicate candidate/);
});
test("workflow keys must be canonical, bounded and control-free",()=>{
 for(const k of ["01/core","0/core","1e0/core","1/co\u0000re","9007199254740992/core","1/ core"])assert.throws(()=>monitor.decide({...task,requiredJobs:[k]},observation()));
});
