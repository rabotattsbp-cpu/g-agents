// Trusted isolated host adapter. Model never sees the audit channel or memory key.
import assert from "node:assert/strict";
import {createInterface} from "node:readline";
import {mkdtempSync,rmSync,readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash,randomBytes} from "node:crypto";
import {openMemoryV2} from "../src/memory-v2.mjs";
import {cleanPilotEvidence} from "../src/pilot-evidence.mjs";
import {createWarmTrialRunner} from "../src/warm-trial-runner.mjs";
import {runPilotLearning} from "../src/pilot-learning-trial.mjs";
const input=createInterface({input:process.stdin,crlfDelay:Infinity});
const lines=input[Symbol.asyncIterator]();
async function receive(){const r=await lines.next();assert.ok(!r.done&&Buffer.byteLength(r.value)<=32768);return JSON.parse(r.value)}
let index=0,failed=false;
async function exchange(frame){
 process.stdout.write(JSON.stringify(frame)+"\n");
 assert.deepEqual(await receive(),{ok:true,index});
}
async function stage(action,details,call){
 assert.equal(failed,false);
 try{
  await exchange({type:"begin",index,action,details});
  const value=await call();
  await exchange({type:"end",index,value});
  index++;
  return value;
 }catch(e){failed=true;throw e}
}
const evidence=cleanPilotEvidence(await receive());
const identity=evidence.identity;
const root=mkdtempSync(join(tmpdir(),"g-ac073-memory-")),dest=mkdtempSync(join(tmpdir(),"g-ac073-restore-")),key=randomBytes(32);
let memory,restore,runner,backup;
try{
 await stage("memory.import",{},()=>{
  memory=openMemoryV2({root,key,create:true});
  const r=memory.importPilotEvidence({id:"current-pilot",source:{recoverPilot:()=>evidence}});
  backup=memory.exportBackup();memory.close();memory=openMemoryV2({root,key});
  assert.equal(memory.status().revision,1);
  return {revision:r.revision,reopen:true,authority:false};
 });
 const recovery=await stage("memory.restore",{},()=>{
  restore=openMemoryV2({root:dest,key,create:true});restore.restoreBackup(backup);
  assert.deepEqual(restore.sharePilotEvidence({identity,recipient:"inspector"}),memory.sharePilotEvidence({identity,recipient:"inspector"}));
  assert.equal(readFileSync(join(dest,"memory-v2.sqlite")).includes(Buffer.from(evidence.receipts[0].proposal_sha256)),false);
  return {restored:true,encrypted:true,revision:restore.status().revision,authority:false};
 });
 const roles=["developer_text","developer_time","developer_integration","inspector"];
 let views;
 const sharing=await stage("memory.views",{},()=>{
  views=Object.fromEntries(roles.map(recipient=>[recipient,restore.sharePilotEvidence({identity,recipient})]));
  const counts=Object.fromEntries(roles.map(r=>[r,views[r].results.length]));
  assert.deepEqual(counts,{developer_text:1,developer_time:1,developer_integration:2,inspector:3});
  assert.ok(Object.values(views).every(v=>v.authority===false&&v.releaseAllowed===false&&v.historical===true));
  assert.equal(restore.sharePilotEvidence({identity:{...identity,pilotSha:"0".repeat(40)},recipient:"inspector"}).results.length,0);
  return {counts,staleExcluded:true,authority:false};
 });
 runner=createWarmTrialRunner({model:"qwen3:4b-instruct",maxCalls:8,maxTokens:64,contextTokens:1024,timeoutMs:45000});
 const auditedRunner=Object.freeze({
  status:()=>runner.status(),
  propose:(role,prompt)=>stage("learning.infer",{role,prompt_sha256:createHash("sha256").update(prompt).digest("hex")},()=>runner.propose(role,prompt))
 });
 const viewMemory={sharePilotEvidence(q){assert.deepEqual(q.identity,identity);assert.ok(Object.hasOwn(views,q.recipient));return views[q.recipient]}};
 const trial=await runPilotLearning({memory:viewMemory,identity,runner:auditedRunner});
 assert.equal(trial.result.healthy,true);assert.equal(failed,false);
 await stage("learning.result",{},()=>({identity,recovery,sharing,trial,budget:runner.status(),authority:false,releaseAllowed:false}));
 assert.equal(index,12);
}finally{runner?.stop();restore?.close();memory?.close();key.fill(0);rmSync(root,{recursive:true,force:true});rmSync(dest,{recursive:true,force:true});input.close()}
