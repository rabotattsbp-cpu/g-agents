// Trusted CI host consumes receipts from the pinned offline pilot, only after exit 0.
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,readFileSync,statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {openMemoryV2} from "../src/memory-v2.mjs";
const identity={pilotSha:"86ba43821411c64559030a4be89c103202c4ed00",appSha:"c29c444caca815112b9a87504a1c8e2bcdd7e0e8",registrySha:"c6bfafc14c334b0c378c0487b4f626f03c64592f",modelManifest:"0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0",runId:Number(process.env.GITHUB_RUN_ID),runAttempt:Number(process.env.GITHUB_RUN_ATTEMPT)};
const path=process.argv[2];assert.ok(path&&statSync(path).size<32*1024*1024);
const lines=readFileSync(path,"utf8").split(/\r?\n/);
const records=lines.filter(x=>x.startsWith("TEAM_REVIEWED ")).map(x=>JSON.parse(x.slice(14)));
const final=lines.filter(x=>x.startsWith("TEAM_COMPLETE ")).map(x=>JSON.parse(x.slice(14)));
assert.equal(records.length,3);assert.equal(final.length,1);
assert.deepEqual(final[0],{authority:false,releaseAllowed:false,roles:["developer_text","developer_time","developer_integration","inspector"],tasks:3});
assert.ok(lines.includes("PILOT_MODEL_HASHES_OK "+identity.modelManifest));
assert.ok(/^[a-f0-9]{40}$/.test(process.env.G_CANDIDATE_SHA??""));
const root=mkdtempSync(join(tmpdir(),"g-ac05-")),dest=mkdtempSync(join(tmpdir(),"g-ac05-restore-")),key=randomBytes(32);
let memory,restore;
try{
 memory=openMemoryV2({root,key,create:true});
 const evidence={identity,receipts:records,authority:false,releaseAllowed:false};
 memory.importPilotEvidence({id:"calendar-"+identity.runId+"-"+identity.runAttempt,source:{recoverPilot:()=>evidence}});
 const backup=memory.exportBackup();memory.close();
 memory=openMemoryV2({root,key});
 const views=Object.fromEntries(final[0].roles.map(recipient=>[recipient,memory.sharePilotEvidence({identity,recipient})]));
 assert.deepEqual(views.developer_text.results.map(r=>r.task),["time_search"]);
 assert.deepEqual(views.developer_time.results.map(r=>r.task),["mapping"]);
 assert.deepEqual(views.developer_integration.results.map(r=>r.task),["mapping","time_search"]);
 assert.equal(views.inspector.results.length,3);
 for(const v of Object.values(views))assert.ok(v.authority===false&&v.releaseAllowed===false&&v.historical===true);
 assert.equal(memory.sharePilotEvidence({identity:{...identity,pilotSha:"0".repeat(40)},recipient:"inspector"}).results.length,0);
 restore=openMemoryV2({root:dest,key,create:true});restore.restoreBackup(backup);
 assert.deepEqual(restore.sharePilotEvidence({identity,recipient:"inspector"}),views.inspector);
 const bytes=readFileSync(join(root,"memory-v2.sqlite"));assert.equal(bytes.includes(Buffer.from(records[0].proposal_sha256)),false);
 console.log("AC05_EVIDENCE "+JSON.stringify({candidateSha:process.env.G_CANDIDATE_SHA,identity,receipts:records.length,views:Object.fromEntries(Object.entries(views).map(([k,v])=>[k,v.results.length])),reopen:true,restore:true,staleExcluded:true,authority:false,releaseAllowed:false}));
}finally{restore?.close();memory?.close();key.fill(0);rmSync(root,{recursive:true,force:true});rmSync(dest,{recursive:true,force:true})}
