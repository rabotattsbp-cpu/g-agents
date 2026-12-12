import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,readFileSync,chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openMemoryV2} from "../src/memory-v2.mjs";
const key=Buffer.alloc(32,19);
const identity={pilotSha:"a".repeat(40),appSha:"b".repeat(40),registrySha:"c".repeat(40),modelManifest:"d".repeat(64),runId:123,runAttempt:1};
const tasks=["mapping","time_search","combined"],actors=["developer_text","developer_time","developer_integration"];
const counts=[[11,2188],[14,382],[11,573]];
const evidence=()=>({identity:{...identity},receipts:tasks.map((task,i)=>({task,actor:actors[i],reviewer:"inspector",checks:counts[i][0],review_checks:counts[i][1],original_unchanged:true,archive_unchanged:true,proposal_sha256:String(i+1).repeat(64),candidate_sha256:String(i+4).repeat(64)})),authority:false,releaseAllowed:false});
function store(t){const root=mkdtempSync(join(tmpdir(),"g-pilot-memory-"));chmodSync(root,0o700);const m=openMemoryV2({root,key,create:true});t.after(()=>{m.close();rmSync(root,{recursive:true,force:true})});return {root,m}}
function put(m,e=evidence(),id="pilot"){return m.importPilotEvidence({id,source:{recoverPilot:()=>e}})}
function get(m,recipient="inspector",scope=identity){return m.sharePilotEvidence({identity:scope,recipient})}
test("exact scope and cross-role historical exchange, no authority",t=>{
 const {m}=store(t);put(m);assert.deepEqual(get(m,"developer_text").results.map(r=>r.task),["time_search"]);assert.deepEqual(get(m,"developer_time").results.map(r=>r.task),["mapping"]);assert.equal(get(m,"developer_integration").results.length,2);assert.equal(get(m).results.length,3);assert.equal(get(m).authority,false);assert.equal(get(m).releaseAllowed,false);
 for(const k of Object.keys(identity)){const v=identity[k];assert.equal(get(m,"inspector",{...identity,[k]:typeof v==="number"?v+1:"e".repeat(v.length)}).results.length,0)}
 assert.throws(()=>get(m,"director"));assert.throws(()=>m.sharePilotEvidence({identity,recipient:"inspector",approve:true}));
});
test("reject incomplete, forged shape, authority, duplicate and wrong counts",t=>{
 const {m}=store(t);
 for(const bad of [{...evidence(),authority:true},{...evidence(),releaseAllowed:true},{...evidence(),receipts:evidence().receipts.slice(0,2)},{...evidence(),receipts:[{...evidence().receipts[0],checks:10},...evidence().receipts.slice(1)]},{...evidence(),receipts:[{...evidence().receipts[0],reviewer:"developer_text"},...evidence().receipts.slice(1)]}]){
 assert.throws(()=>put(m,bad));assert.equal(m.status().revision,0)}
 put(m);assert.throws(()=>put(m));assert.throws(()=>put(m,evidence(),"different"));assert.equal(m.status().revision,1);
});
test("encrypted schema3 reopen and backup; legacy schema2 remains readable",t=>{
 const {m,root}=store(t),legacy=m.exportBackup();put(m);const backup=m.exportBackup();m.close();
 const reopened=openMemoryV2({root,key});t.after(()=>reopened.close());assert.equal(get(reopened).results.length,3);
 const bytes=readFileSync(join(root,"memory-v2.sqlite"));for(const s of ["developer_text","mapping",identity.pilotSha])assert.equal(bytes.includes(Buffer.from(s)),false);
 const dest=store(t);dest.m.restoreBackup(backup);assert.deepEqual(get(dest.m),get(reopened));
 const old=store(t);old.m.restoreBackup(legacy);assert.equal(get(old.m).results.length,0);put(old.m);assert.equal(get(old.m).results.length,3);
});
test("two connections share evidence, no overwrite and wrong key",t=>{
 const {m,root}=store(t),other=openMemoryV2({root,key});t.after(()=>other.close());put(m);assert.equal(get(other).results.length,3);assert.throws(()=>put(other));assert.throws(()=>openMemoryV2({root,key:Buffer.alloc(32,20)}));
});
test("legacy arithmetic and pilot records coexist; legacy query is unchanged",t=>{
 const {m}=store(t);put(m);const model="qwen2.5-coder:1.5b",models={Director:model,Developer:model,Inspector:model},candidateSha="f".repeat(40);
 const h={state:"HISTORICAL_COMPLETE",identity:{candidateSha,models,task:"synthetic-addition-v1"},attempts:[{attempt:1,state:"BLOCKED",stage:"Developer",diagnostic:"STAGE_REJECTED",sandboxRuns:0}],result:"BLOCKED"};
 m.importHistory({id:"old",source:{recover:()=>h}});assert.deepEqual(m.recover("old"),h);assert.equal(m.search({candidateSha,models,terms:["blocked"],limit:8}).experience.blocked,1);assert.equal(get(m).results.length,3);assert.equal(m.status().revision,2);assert.throws(()=>m.importHistory({id:"pilot",source:{recover:()=>h}}));
});
