import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,chmodSync,readFileSync,symlinkSync,statSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {DatabaseSync} from "node:sqlite";
import {openExperimentMemory} from "../src/experiment-memory.mjs";
import {openMemoryV2} from "../src/memory-v2.mjs";
import {retrieveExperience} from "../src/experience.mjs";
const key=Buffer.alloc(32,13),candidateSha="a".repeat(40),model="qwen2.5-coder:1.5b";
const models={Director:model,Developer:model,Inspector:model},identity={candidateSha,models,task:"synthetic-addition-v1"};
const bad={attempt:1,state:"EXPERIMENT_FAILED",replayCases:0,replayMatched:0,expressionHash:"b".repeat(64),baselineMatched:1,baselineCases:23,reviewMatched:1,reviewCases:4,sandboxRuns:2};
const good={...bad,attempt:2,state:"EXPERIMENT_PASSED",baselineMatched:23,reviewMatched:4,replayCases:27,replayMatched:27,sandboxRuns:3};
function root(t){const p=mkdtempSync(join(tmpdir(),"g-memory-v2-"));chmodSync(p,0o700);t.after(()=>rmSync(p,{recursive:true,force:true}));return p}
function fixture(t){
 const old=openExperimentMemory(root(t),key);
 for(const id of ["repair","stale","blocked"]){
  const s=old.begin(id,id==="stale"?{...identity,candidateSha:"c".repeat(40)}:identity);
  if(id==="blocked"){s.attempt({attempt:1,state:"BLOCKED",stage:"Developer",diagnostic:"STAGE_REJECTED",sandboxRuns:0});s.finish("BLOCKED")}
  else{s.attempt(bad);s.attempt(good);s.finish("EXPERIMENT_PASSED")}
 }
 old.begin("incomplete",identity);return old;
}
function store(t){const p=root(t),m=openMemoryV2({root:p,key,create:true});t.after(()=>m.close());return {p,m}}
const query={candidateSha,models,terms:["addition"],limit:8};
test("SQLite persistence, legacy import, old Experience API compatibility",t=>{
 const old=fixture(t),{p,m}=store(t);m.importHistory({source:old,id:"repair"});m.close();
 const reopened=openMemoryV2({root:p,key});t.after(()=>reopened.close());
 assert.deepEqual(reopened.recover("repair"),old.recover("repair"));
 assert.equal(retrieveExperience({memory:reopened,sessionIds:["repair"],candidateSha,models}).repaired,1);
 assert.equal(reopened.status().revision,1);
 assert.equal(statSync(join(p,"memory-v2.sqlite")).mode&0o077,0);
 const bytes=readFileSync(join(p,"memory-v2.sqlite"));for(const s of ["repair",candidateSha,model,"EXPERIMENT_PASSED"])assert.equal(bytes.includes(Buffer.from(s)),false);
});
test("FTS filters current candidate/model, error stage and limit; no stale history",t=>{
 const old=fixture(t),{m}=store(t);for(const id of ["repair","stale","blocked"])m.importHistory({source:old,id});
 const all=m.search(query);assert.equal(all.experience.completed,2);assert.equal(all.experience.repaired,1);assert.equal(all.experience.blocked,1);
 const result=m.search({...query,terms:["blocked","developer"]});assert.deepEqual(result.sessionIds,["blocked"]);assert.equal(result.experience.stageCounts.Developer,1);assert.equal(result.authority,false);
 assert.equal(m.search({...query,limit:1}).sessionIds.length,1);
 assert.equal(m.search({...query,models:{...models,Director:"smollm2:135m"}}).experience.completed,0);
 assert.throws(()=>m.search({...query,terms:['" OR *']}));assert.throws(()=>m.search({...query,terms:Array(1)}));
});
test("encrypted backup and restore, wrong key and corruption rejected, no overwrite",t=>{
 const old=fixture(t),{m}=store(t),dest=store(t);m.importHistory({source:old,id:"repair"});const backup=m.exportBackup();
 assert.throws(()=>dest.m.restoreBackup((backup[0]==="A"?"B":"A")+backup.slice(1)),/authentication|invalid/);
 assert.equal(dest.m.status().revision,0);assert.equal(dest.m.restoreBackup(backup).revision,1);
 assert.deepEqual(dest.m.recover("repair"),m.recover("repair"));assert.throws(()=>dest.m.restoreBackup(backup),/empty/);
 assert.throws(()=>openMemoryV2({root:dest.p,key:Buffer.alloc(32,14)}),/authentication/);
});
test("duplicate/incomplete/contradictory histories fail closed, no partial write",t=>{
 const old=fixture(t),{m}=store(t);m.importHistory({source:old,id:"repair"});
 assert.throws(()=>m.importHistory({source:old,id:"repair"}));assert.throws(()=>m.importHistory({source:old,id:"incomplete"}));
 assert.throws(()=>m.importHistory({source:{recover:()=>({...old.recover("repair"),result:"BLOCKED"})},id:"false"}));
 assert.equal(m.status().revision,1);
});
test("two connections serialize updates without lost records",t=>{
 const old=fixture(t),{p,m}=store(t),other=openMemoryV2({root:p,key});t.after(()=>other.close());
 m.importHistory({source:old,id:"repair"});other.importHistory({source:old,id:"blocked"});
 assert.equal(m.status().revision,2);assert.equal(other.status().revision,2);assert.throws(()=>other.importHistory({source:old,id:"repair"}));assert.equal(m.search(query).experience.completed,2);
});
test("database tampering, deletion, wrong schema and symlink rejected",t=>{
 const old=fixture(t),{p,m}=store(t);m.importHistory({source:old,id:"repair"});m.close();
 const raw=new DatabaseSync(join(p,"memory-v2.sqlite"));raw.exec("UPDATE memory SET payload='AAAA'");raw.close();assert.throws(()=>openMemoryV2({root:p,key}));
 const second=store(t);second.m.close();const raw2=new DatabaseSync(join(second.p,"memory-v2.sqlite"));raw2.exec("DELETE FROM memory");raw2.close();assert.throws(()=>openMemoryV2({root:second.p,key}));
 const third=root(t);symlinkSync(join(p,"memory-v2.sqlite"),join(third,"memory-v2.sqlite"));assert.throws(()=>openMemoryV2({root:third,key}),/unsafe/);
});
test("stress: malformed queries and imports rejected; capacity and bounded selection",t=>{
 const old=fixture(t),{m}=store(t);let reads=0;
 for(let i=0;i<1000;i++){assert.throws(()=>m.importHistory({source:{recover(){reads++}},id:"../"+i}));assert.throws(()=>m.search({...query,terms:["x"+i]}))}
 assert.equal(reads,0);
 const source={recover:()=>old.recover("repair")};
 for(let i=0;i<256;i++)m.importHistory({source,id:"case-"+i});
 assert.equal(m.status().revision,256);assert.throws(()=>m.importHistory({source,id:"overflow"}),/full/);
 assert.equal(m.search(query).sessionIds.length,8);
});
