import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,chmodSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {openExperimentMemory} from "../src/experiment-memory.mjs";
import {createKnowledgeLearning} from "../src/knowledge-learning.mjs";
const candidateSha="a".repeat(40),registrySha="c".repeat(40),model="qwen2.5-coder:1.5b";
const models={Director:model,Developer:model,Inspector:model},context={candidateSha,registrySha,models};
const identity={candidateSha,models,task:"synthetic-addition-v1"};
const bad={attempt:1,state:"EXPERIMENT_FAILED",replayCases:0,replayMatched:0,expressionHash:"b".repeat(64),baselineMatched:1,baselineCases:23,reviewMatched:1,reviewCases:4,sandboxRuns:2};
const good={...bad,attempt:2,state:"EXPERIMENT_PASSED",baselineMatched:23,reviewMatched:4,replayCases:27,replayMatched:27,sandboxRuns:3};
function fixture(t){
 const root=mkdtempSync(join(tmpdir(),"g-knowledge-"));chmodSync(root,0o700);t.after(()=>rmSync(root,{recursive:true,force:true}));
 const key=Buffer.alloc(32,7),memory=openExperimentMemory(root,key),s=memory.begin("repair",identity);
 s.attempt(bad);s.attempt(good);s.finish(good.state);return {root,memory:openExperimentMemory(root,key)};
}
const answers=["C","A","B","B","C","A","B","C","A"];
function factory({improve=true,regress=false,wrongModel=false,failCall=false}={}){
 let created=0;const calls=[];
 return {calls,createRunner(){created++;let n=0;return {
  status:()=>({attempted:n,remaining:9-n,active:false,stopped:false,maxRequestedGeneratedTokens:2304}),
  async propose(role,prompt){const i=n++;calls.push({role,prompt});if(failCall)throw Error("offline");
   const guided=prompt.includes("Historical lesson");let summary=answers[i];
   if(i===0&&(!guided||!improve))summary="A";
   if(i===3&&guided&&regress)summary="A";
   return {role,kind:"untrusted-proposal",model:wrongModel?"other":model,summary}
  }
 }}}
}
const create=(memory,extra={})=>createKnowledgeLearning({memory,sessionIds:["repair"],context,...extra});
test("authenticated memory supplies fixed role lesson IDs without raw records or model calls",t=>{
 const {memory}=fixture(t),k=create(memory),p=k.proposal();assert.equal(p.history.repaired,1);assert.equal(p.lessons.length,3);assert.equal(p.authority,false);
 assert.equal(k.decorateTask({role:"Director",task:"new task",currentContext:context}),"new task");assert.throws(()=>p.lessons.push({}));
 assert.ok(!JSON.stringify(p).includes("expressionHash"));
});
test("paired fresh decision trial retains only improved role; all evidence remains unverified",async t=>{
 const {memory}=fixture(t),k=create(memory),f=factory(),r=await k.runTrial({createRunner:f.createRunner,pass:1,currentContext:context});
 assert.deepEqual(r.eligibleRoles,["Director"]);assert.equal(r.requests,18);assert.equal(r.baseline.filter(x=>x.passed).length,8);assert.equal(r.guided.filter(x=>x.passed).length,9);assert.equal(r.verified,false);assert.equal(r.releaseAllowed,false);
 assert.equal(f.calls.filter(x=>x.prompt.includes("Historical lesson")).length,9);
 assert.ok(f.calls.every(x=>!x.prompt.includes(candidateSha)&&!x.prompt.includes("expressionHash")));
 assert.match(k.decorateTask({role:"Director",task:"new task",currentContext:context}),/All current checks remain mandatory/);
 assert.equal(k.decorateTask({role:"Developer",task:"new task",currentContext:context}),"new task");
 await assert.rejects(k.runTrial({createRunner:f.createRunner,pass:1,currentContext:context}));
});
test("paired order reversed; equal scores and any case regression prevent promotion",async t=>{
 const {memory}=fixture(t);
 for(const options of [{improve:false},{regress:true}]){
  const k=create(memory),f=factory(options),r=await k.runTrial({createRunner:f.createRunner,pass:2,currentContext:context});assert.deepEqual(r.order,["guided","baseline"]);assert.deepEqual(r.eligibleRoles,[]);assert.equal(k.decorateTask({role:"Director",task:"new",currentContext:context}),"new");
 }
});
test("stale candidate, registry and model never reuse learned advice",async t=>{
 const {memory}=fixture(t),k=create(memory),f=factory();await k.runTrial({createRunner:f.createRunner,pass:1,currentContext:context});
 for(const c of [{...context,candidateSha:"d".repeat(40)},{...context,registrySha:"d".repeat(40)},{...context,models:{...models,Director:"smollm2:135m"}}])assert.throws(()=>k.decorateTask({role:"Director",task:"new",currentContext:c}),/stale/);
 assert.throws(()=>k.decorateTask({role:"Director",task:"x".repeat(4096),currentContext:context}),/budget/);
});
test("tampering fails closed and incomplete/stale memory does not create lessons",t=>{
 const {root,memory}=fixture(t);memory.begin("unfinished",identity);
 const k=create(memory,{sessionIds:["unfinished"]});assert.equal(k.proposal().lessons.length,0);
 const stale=create(memory,{context:{...context,candidateSha:"d".repeat(40)}});assert.equal(stale.proposal().lessons.length,0);
 const file=join(root,"repair","1.json"),v=JSON.parse(readFileSync(file,"utf8"));v.body.data.baselineMatched=23;writeFileSync(file,JSON.stringify(v));assert.throws(()=>create(memory),/authentication/);
});
test("runner rejection, invalid identity and reused runner abort without eligible advice",async t=>{
 const {memory}=fixture(t);
 for(const opts of [{wrongModel:true},{failCall:true}]){
  const k=create(memory),f=factory(opts);await assert.rejects(k.runTrial({createRunner:f.createRunner,pass:1,currentContext:context}));assert.equal(k.status().state,"BLOCKED");assert.equal(k.decorateTask({role:"Director",task:"new",currentContext:context}),"new");
 }
 const k=create(memory),r=factory().createRunner();await assert.rejects(k.runTrial({createRunner:()=>r,pass:1,currentContext:context}),/fresh runner/);
});
test("stress: malformed and duplicate history cannot reach storage",()=>{
 let reads=0;const memory={recover(){reads++}};
 for(let i=0;i<1000;i++)assert.throws(()=>create(memory,{sessionIds:["../"+i]}));
 assert.throws(()=>create(memory,{sessionIds:Array(1)}));assert.throws(()=>create(memory,{sessionIds:["x","x"]}));assert.equal(reads,0);
});
