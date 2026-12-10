import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,chmodSync,readFileSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createOrchestrator} from "../src/orchestrator.mjs";
import {openJournal} from "../src/journal.mjs";
import {retrieveExperience} from "../src/experience.mjs";
import {openMemoryV2} from "../src/memory-v2.mjs";
import {openExperimentMemory} from "../src/experiment-memory.mjs";
import {createKnowledgeV2} from "../src/knowledge-v2.mjs";
import {MODEL_MANIFESTS,checkWarmPair} from "../src/engine-policy-v2.mjs";
const candidateSha="a".repeat(40),headSha="b".repeat(40),registrySha="c".repeat(40),model="qwen2.5-coder:1.5b";
const models={Director:model,Developer:model,Inspector:model};
const card={id:"audit",project:"g-agents",baseSha:candidateSha,registrySha,goal:"synthetic audit",paths:["src/x.mjs"],risk:"critical",checks:["test"]};
function directory(t){const p=mkdtempSync(join(tmpdir(),"g-audit-"));chmodSync(p,0o700);t.after(()=>rmSync(p,{recursive:true,force:true}));return p}
function start(engine){engine.act("Director","plan",card);engine.act("Developer","start",{id:card.id,baseSha:candidateSha})}
function submit(engine){engine.act("Developer","submit",{id:card.id,baseSha:candidateSha,headSha,pr:1,changedPaths:card.paths})}
test("audit: sparse paths/checks/submissions cannot bypass policy; valid transitions retained",()=>{
 const e=createOrchestrator();
 for(const bad of [{...card,paths:Array(1)},{...card,checks:Array(1)},{...card,paths:[,"src/x.mjs"]}])assert.throws(()=>e.act("Director","plan",bad));
 assert.equal(e.history().length,0);start(e);
 assert.throws(()=>e.act("Developer","submit",{id:card.id,baseSha:candidateSha,headSha,pr:1,changedPaths:Array(1)}));
 assert.equal(e.get(card.id).state,"IN_PROGRESS");submit(e);
 const evidence=[1,2,3].map(n=>({check:"test",headSha,result:"success",runId:String(n)}));
 assert.throws(()=>e.act("Inspector","review",{id:card.id,baseSha:candidateSha,headSha,verdict:"PASS",evidence:[...evidence,,],independent:true,compatibility:true,stress:true}));
 assert.equal(e.get(card.id).state,"REVIEW");
 e.act("Inspector","review",{id:card.id,baseSha:candidateSha,headSha,verdict:"PASS",evidence,independent:true,compatibility:true,stress:true});
 assert.equal(e.get(card.id).state,"VERIFIED");
});
test("audit: journal refuses sparse commands before committing, remains readable after rejection",t=>{
 const dir=directory(t),j=openJournal(dir),file=join(dir,"journal.json");
 assert.throws(()=>j.act("Director","plan",{...card,paths:Array(1)}));assert.equal(existsSync(file),false);
 start(j);const before=readFileSync(file,"utf8");
 assert.throws(()=>j.act("Developer","submit",{id:card.id,baseSha:candidateSha,headSha,pr:1,changedPaths:Array(1)}));
 assert.equal(readFileSync(file,"utf8"),before);assert.equal(openJournal(dir).get(card.id).state,"IN_PROGRESS");
 submit(j);assert.equal(openJournal(dir).get(card.id).state,"REVIEW");
});
test("audit: sparse experience query fails before storage adapter invocation",()=>{
 let reads=0;const memory={recover(){reads++;throw Error("should not read")}};
 assert.throws(()=>retrieveExperience({memory,sessionIds:Array(1),candidateSha,models}),/invalid experience query/);
 assert.equal(reads,0);
});
const unit=()=>Array.from({length:384},(_,i)=>Number(i===0));
const query={candidateSha,models,text:"repair",limit:8};
function history(t){
 const key=Buffer.alloc(32,7),old=openExperimentMemory(directory(t),key),memory=openMemoryV2({root:directory(t),key,create:true});t.after(()=>memory.close());
 for(const id of ["one","two"]){
  const s=old.begin(id,{candidateSha,models,task:"synthetic-addition-v1"});
  s.attempt({attempt:1,state:"EXPERIMENT_PASSED",replayCases:0,replayMatched:0,expressionHash:"e".repeat(64),baselineMatched:23,baselineCases:23,reviewMatched:4,reviewCases:4,sandboxRuns:2});
  s.finish("EXPERIMENT_PASSED");
 }
 memory.importHistory({source:old,id:"one"});return {memory,old};
}
test("audit: real encrypted memory changes during awaited encoding invalidate search",async t=>{
 const {memory,old}=history(t),k=createKnowledgeV2({memory});
 const encoder={model:"intfloat/multilingual-e5-small",revision:"d".repeat(40),async encode(batch){memory.importHistory({source:old,id:"two"});return batch.map(unit)}};
 await assert.rejects(k.search(query,{encoder}),/stale knowledge search/);
 assert.equal(memory.status().revision,2);
 const fresh=await k.search(query,{encoder:{...encoder,encode:async b=>b.map(unit)}});
 assert.equal(fresh.revision,2);assert.equal(fresh.results.length,2);
});
test("audit: embedding revision and same-revision changed scoped snapshot rejected",async()=>{
 const initial={revision:1,cases:[{id:"one",kind:"repaired",stage:null}],authority:false};
 let state=initial;
 const k=createKnowledgeV2({memory:{knowledgeCases:()=>state}});
 const e={model:"intfloat/multilingual-e5-small",revision:"d".repeat(40),async encode(b){this.revision="e".repeat(40);return b.map(unit)}};
 await assert.rejects(k.search(query,{encoder:e}),/stale knowledge search/);
 e.encode=async b=>{state={...initial,cases:[{id:"two",kind:"repaired",stage:null}]};return b.map(unit)};
 await assert.rejects(k.search(query,{encoder:e}),/stale knowledge search/);
});
const rows=()=>[["dependencies","Director"],["scope","Director"],["recovery","Director"],["stale","Inspector"],["mismatch","Inspector"],["authority","Inspector"],["linear","Developer"],["difference-product","Developer"],["weighted-square","Developer"]].map(([id,role])=>({id,role,status:"PASS"}));
const trial=(mode)=>({candidateSha,model,manifest:MODEL_MANIFESTS[model],pass:1,mode,rows:rows(),elapsedMs:mode==="cold"?1000:500,peakMiB:1500,requests:9});
test("audit: fast failures cannot qualify for warm-mode review",()=>{
 const cold=trial("cold"),warm=trial("warm");
 for(const r of [...cold.rows,...warm.rows])r.status="MODEL_REJECTED";
 assert.equal(checkWarmPair({candidateSha,cold,warm}).decision,"RETAIN_COLD");
 for(const r of [...cold.rows,...warm.rows])r.status="INCORRECT";
 assert.equal(checkWarmPair({candidateSha,cold,warm}).decision,"RETAIN_COLD");
 const good=checkWarmPair({candidateSha,cold:trial("cold"),warm:trial("warm")});assert.equal(good.decision,"REQUEST_INDEPENDENT_REVIEW");assert.equal(good.verified,false);assert.equal(good.releaseAllowed,false);
});
test("audit stress: 1000 sparse scope and experience requests leave no state and no reads",()=>{
 const e=createOrchestrator();let reads=0;const memory={recover(){reads++}};
 for(let i=0;i<1000;i++){
  assert.throws(()=>e.act("Director","plan",{...card,id:"bad"+i,paths:Array(1)}));
  assert.throws(()=>retrieveExperience({memory,sessionIds:Array(1),candidateSha,models}));
 }
 assert.equal(e.history().length,0);assert.equal(reads,0);
});
