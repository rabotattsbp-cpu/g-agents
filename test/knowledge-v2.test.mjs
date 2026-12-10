import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,chmodSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {openExperimentMemory} from "../src/experiment-memory.mjs";
import {openMemoryV2} from "../src/memory-v2.mjs";
import {createKnowledgeV2} from "../src/knowledge-v2.mjs";
const key=Buffer.alloc(32,19),candidateSha="a".repeat(40),model="qwen2.5-coder:1.5b",models={Director:model,Developer:model,Inspector:model};
const bad={attempt:1,state:"EXPERIMENT_FAILED",replayCases:0,replayMatched:0,expressionHash:"b".repeat(64),baselineMatched:1,baselineCases:23,reviewMatched:1,reviewCases:4,sandboxRuns:2};
const good={...bad,attempt:2,state:"EXPERIMENT_PASSED",baselineMatched:23,reviewMatched:4,replayCases:27,replayMatched:27,sandboxRuns:3};
function root(t){const p=mkdtempSync(join(tmpdir(),"g-knowledge-v2-"));chmodSync(p,0o700);t.after(()=>rmSync(p,{recursive:true,force:true}));return p}
function fixture(t){
 const old=openExperimentMemory(root(t),key),memory=openMemoryV2({root:root(t),key,create:true});t.after(()=>memory.close());
 for(const [id,kind,stage] of [["repair","repaired"],["failed","failed"],["success","firstpass"],["devblock","blocked","Developer"],["inspectblock","blocked","Inspector"],["stale","repaired"],["different","repaired"]]){
  const s=old.begin(id,{candidateSha:id==="stale"?"c".repeat(40):candidateSha,models:id==="different"?{...models,Director:"smollm2:135m"}:models,task:"synthetic-addition-v1"});
  if(kind==="blocked"){s.attempt({attempt:1,state:"BLOCKED",stage,diagnostic:"STAGE_REJECTED",sandboxRuns:0});s.finish("BLOCKED")}
  else if(kind==="firstpass"){s.attempt({...good,attempt:1,replayCases:0,replayMatched:0,sandboxRuns:2});s.finish(good.state)}
  else{s.attempt(bad);if(kind==="repaired")s.attempt(good);s.finish(kind==="repaired"?good.state:bad.state)}
  memory.importHistory({source:old,id});
 }
 return {memory,k:createKnowledgeV2({memory})};
}
const q=(text,extra={})=>({candidateSha,models,text,limit:8,...extra});
const ids=r=>r.results.map(x=>x.id);
test("hybrid ranking fuses lexical and semantic signals and filters historical scope",async t=>{
 const {k}=fixture(t),r=await k.search(q("addition repaired"));assert.deepEqual(ids(r),["repair"]);assert.equal(r.results[0].lexicalRank,1);assert.equal(r.results[0].semanticRank,1);assert.equal(r.authority,false);assert.equal(r.verified,false);assert.equal(r.revision,7);
 assert.deepEqual(ids(await k.search(q("addition",{candidateSha:"d".repeat(40)}))),[]);
 assert.deepEqual(ids(await k.search(q("addition",{models:{...models,Developer:"smollm2:135m"}}))),[]);
});
test("cross-language concept retrieval, synonyms and specific error stage",async t=>{
 const {k}=fixture(t);
 for(const [text,expected] of [["исправить","repair"],["fixed","repair"],["ошибка","failed"],["успех","success"],["блокировка разработчик","devblock"],["отказ инспектор","inspectblock"],["blocked programmer","devblock"],["rejected reviewer","inspectblock"]]){
  const r=await k.search(q(text));assert.deepEqual(ids(r),[expected],text);
 }
 assert.equal((await k.search(q("исправить"))).results[0].lexicalRank,null);
 assert.deepEqual(ids(await k.search(q("unknown topic"))),[]);
 assert.deepEqual(ids(await k.search(q("addition blocked inspector"))),["inspectblock"]);
});
test("bounded deterministic rankings and no raw history in result",async t=>{
 const {k}=fixture(t),a=await k.search(q("addition",{limit:2})),b=await k.search(q("addition",{limit:2}));assert.deepEqual(a,b);assert.equal(a.results.length,2);
 assert.ok(!JSON.stringify(a).includes("expressionHash"));assert.ok(!JSON.stringify(a).includes(candidateSha));assert.throws(()=>a.results.push({}));
});
test("invalid queries fail before memory access; stress 1000 requests",async()=>{
 let reads=0;const k=createKnowledgeV2({memory:{knowledgeCases(){reads++;throw Error("unexpected access")}}});
 for(let i=0;i<1000;i++)await assert.rejects(k.search(q("x",{limit:i+9})));
 for(const input of [q("x".repeat(513)),q("x\u202e"),q(""),q("x",{candidateSha:"main"}),q("x",{models:{...models,Director:"remote"}}),{...q("x"),command:"execute"}])await assert.rejects(k.search(input));
 assert.equal(reads,0);
});
test("optional E5 contract sends fixed sanitized passages and rejects malformed vectors",async t=>{
 const {k}=fixture(t),seen=[],unit=i=>Array.from({length:384},(_,j)=>Number(j===i));
 const encoder={model:"intfloat/multilingual-e5-small",revision:"d".repeat(40),async encode(batch){seen.push(...batch);return batch.map(s=>unit(s.startsWith("query:")||s.includes("repaired")?0:1))}};
 const r=await k.search(q("необычная формулировка"),{encoder});assert.deepEqual(ids(r),["repair"]);assert.equal(r.mode,"HYBRID_E5_ADAPTER");assert.equal(r.embeddingRevision,encoder.revision);
 assert.ok(seen[0].startsWith("query: "));assert.ok(seen.slice(1).every(s=>s.startsWith("passage: ")));assert.ok(!seen.join(" ").includes(candidateSha));assert.ok(!seen.join(" ").includes("devblock"));
 for(const bad of [{...encoder,revision:"main"},{...encoder,encode:async b=>b.map(()=>Array(384).fill(0))},{...encoder,encode:async b=>b.map(()=>[1,2])}])await assert.rejects(k.search(q("repair"),{encoder:bad}));
});
test("malformed history fails closed; no semantic result is authority",async()=>{
 const k=createKnowledgeV2({memory:{knowledgeCases:()=>({revision:2,cases:[{id:"a",kind:"blocked",stage:"Other"}],authority:false})}});
 await assert.rejects(k.search(q("blocked")),/invalid knowledge case/);
 const dup=createKnowledgeV2({memory:{knowledgeCases:()=>({revision:2,cases:[{id:"a",kind:"failed",stage:null},{id:"a",kind:"failed",stage:null}],authority:false})}});
 await assert.rejects(dup.search(q("failed")),/duplicate|invalid knowledge case/);
});
