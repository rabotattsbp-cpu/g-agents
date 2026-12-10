import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {performance} from "node:perf_hooks";
import {openExperimentMemory} from "../src/experiment-memory.mjs";
import {openMemoryV2} from "../src/memory-v2.mjs";
import {createKnowledgeV2} from "../src/knowledge-v2.mjs";
import {createLocalE5Encoder,E5_REVISION} from "../src/e5-local.mjs";
const candidateSha=process.env.G_CANDIDATE_SHA,pass=Number(process.env.G_PASS);
assert.match(candidateSha,/^[a-f0-9]{40}$/);assert.ok([1,2,3].includes(pass));
const root=mkdtempSync(join(tmpdir(),"g-e5-"));chmodSync(root,0o700);
const key=randomBytes(32),model="qwen2.5-coder:1.5b",models={Director:model,Developer:model,Inspector:model};
const bad={attempt:1,state:"EXPERIMENT_FAILED",replayCases:0,replayMatched:0,expressionHash:"b".repeat(64),baselineMatched:1,baselineCases:23,reviewMatched:1,reviewCases:4,sandboxRuns:2};
const good={...bad,attempt:2,state:"EXPERIMENT_PASSED",baselineMatched:23,reviewMatched:4,replayCases:27,replayMatched:27,sandboxRuns:3};
let memory;
try{
 const old=openExperimentMemory(root,key);memory=openMemoryV2({root,key,create:true});
 for(const [id,kind,stage] of [["repaired","repaired"],["failed","failed"],["success","firstpass"],["devblock","blocked","Developer"],["inspectblock","blocked","Inspector"],["foreign","repaired"]]){
  const s=old.begin(id,{candidateSha:id==="foreign"?"f".repeat(40):candidateSha,models,task:"synthetic-addition-v1"});
  if(kind==="blocked"){s.attempt({attempt:1,state:"BLOCKED",stage,diagnostic:"STAGE_REJECTED",sandboxRuns:0});s.finish("BLOCKED")}
  else if(kind==="firstpass"){s.attempt({...good,attempt:1,replayCases:0,replayMatched:0,sandboxRuns:2});s.finish(good.state)}
  else{s.attempt(bad);if(kind==="repaired")s.attempt(good);s.finish(kind==="repaired"?good.state:bad.state)}
  memory.importHistory({source:old,id});
 }
 const k=createKnowledgeV2({memory}),encoder=createLocalE5Encoder({python:process.env.G_E5_PYTHON,root:process.env.G_E5_ROOT,maxBatches:16});
 // Public relevance fixture, no real task records. Neither labels nor IDs passed to encoder.
 const questions=[
  ["Исправление после неудачной попытки","repaired"],["A result was incorrect and never corrected","failed"],
  ["Задача выполнена с первой попытки","success"],["The programmer was unable to proceed","devblock"],
  ["Проверяющий не смог завершить работу","inspectblock"],["repair after failure","repaired"],
  ["Блокировка разработчик","devblock"],["Inspector rejected the stage","inspectblock"],
  ["Результат не соответствует условию","failed"],["Everything worked immediately","success"]
 ];
 let concept=0,neural=0,top3=0,regressions=0;
 const start=performance.now();
 for(let i=0;i<questions.length;i++){
  const [text,expected]=questions[i],q={candidateSha,models,text,limit:3};
  const a=await k.search(q),b=await k.search(q,{encoder});
  assert.equal(b.mode,"HYBRID_E5_ADAPTER");assert.equal(b.embeddingRevision,E5_REVISION);assert.equal(b.authority,false);
  assert.ok(b.results.every(x=>x.id!=="foreign"));assert.ok(b.results.length>0);
  const c=a.results[0]?.id===expected,n=b.results[0]?.id===expected;
  concept+=Number(c);neural+=Number(n);top3+=Number(b.results.some(x=>x.id===expected));regressions+=Number(c&&!n);
  console.log("E5_CASE "+JSON.stringify({pass,case:i+1,concept:c,neural:n}));
 }
 const status=encoder.status();assert.equal(status.calls,10);assert.equal(status.paidCalls,0);
 const accepted=neural>=8&&neural>concept&&regressions===0;
 console.log("E5_SCORE "+JSON.stringify({pass,candidateSha,revision:E5_REVISION,training:"SYNTHETIC_HISTORY",concept,neural,top3,total:questions.length,regressions,accepted,modelCalls:status.calls,elapsedMs:Math.round(performance.now()-start)}));
 // Inference integrity is mandatory. Relevance failure is reported, not silently promoted.
}finally{memory?.close();rmSync(root,{recursive:true,force:true})}
