import {DatabaseSync} from "node:sqlite";
import {createCipheriv,createDecipheriv,randomBytes,createHmac} from "node:crypto";
import {lstatSync,openSync,closeSync,constants} from "node:fs";
import {isAbsolute,join} from "node:path";
import {retrieveExperience} from "./experience.mjs";
import {cleanStart,cleanAttempt} from "./experiment-memory.mjs";
import {cleanPilotEvidence,pilotView} from "./pilot-evidence.mjs";

const MAX=256, MAX_BYTES=1024*1024;
const schema="CREATE TABLE memory (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL) STRICT";
const roles=["Director","Developer","Inspector"];
const stages=[...roles,"BaselineSandbox","ReviewSandbox","ReplaySandbox"];
const modelIds=["smollm2:135m","smollm2:360m","qwen2.5-coder:0.5b","qwen2.5-coder:1.5b"];
const terms=["addition","firstpass","repaired","failed","blocked",...stages.map(x=>x.toLowerCase())];
const idOK=v=>typeof v==="string"&&v.length>=1&&v.length<=80&&!/[^A-Za-z0-9_-]/.test(v);
const sha=v=>typeof v==="string"&&v.length===40&&!/[^a-f0-9]/.test(v);
const exact=(v,keys)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const need=(v,m)=>{if(!v)throw Error(m)};
const dense=(v,max)=>Array.isArray(v)&&v.length<=max&&Array.from({length:v.length},(_,i)=>Object.hasOwn(v,i)).every(Boolean);
const freeze=v=>{if(v&&typeof v==="object"){for(const x of Object.values(v))freeze(x);Object.freeze(v)}return v};
function privateDir(root){
 const s=lstatSync(root);need(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o077)===0,"unsafe memory directory");
}
function privateFile(path){
 const s=lstatSync(path);need(s.isFile()&&s.uid===process.getuid()&&s.nlink===1&&(s.mode&0o077)===0&&s.size<=4*MAX_BYTES,"unsafe memory file");
}
function checkSidecars(path){
 for(const suffix of ["-journal","-wal","-shm"]){try{privateFile(path+suffix)}catch(e){if(e.code!=="ENOENT")throw e}}
}
function canonicalHistory(h){
 need(exact(h,["state","identity","attempts","result"])&&h.state==="HISTORICAL_COMPLETE"&&dense(h.attempts,2)&&h.attempts.length>=1,"complete historical record required");
 const identity=cleanStart(h.identity),attempts=h.attempts.map((a,i)=>cleanAttempt(a,i+1));
 need((attempts.length===1||attempts[0].state==="EXPERIMENT_FAILED")&&h.result===attempts.at(-1).state,"invalid history transition");
 return {state:"HISTORICAL_COMPLETE",identity,attempts,result:h.result};
}
function canonicalSnapshot(v){
 const legacy=v?.schema===2;
 need((legacy?exact(v,["schema","revision","records"]):v?.schema===3&&exact(v,["schema","revision","records","pilotRecords"]))&&dense(v.records,MAX),"invalid memory snapshot");
 const pilotRecords=legacy?[]:v.pilotRecords;
 need(dense(pilotRecords,MAX)&&v.records.length+pilotRecords.length<=MAX&&v.revision===v.records.length+pilotRecords.length,"invalid memory capacity");
 const seen=new Set(),records=v.records.map(r=>{
  need(exact(r,["id","history"])&&idOK(r.id)&&!seen.has(r.id),"invalid or duplicate memory identity");seen.add(r.id);
  return {id:r.id,history:canonicalHistory(r.history)};
 });
 const scopes=new Set();
 const pilots=pilotRecords.map(r=>{
  need(exact(r,["id","evidence"])&&idOK(r.id)&&!seen.has(r.id),"invalid or duplicate pilot identity");seen.add(r.id);
  const evidence=cleanPilotEvidence(r.evidence),scope=JSON.stringify(evidence.identity);
  need(!scopes.has(scope),"duplicate pilot scope");scopes.add(scope);
  return {id:r.id,evidence};
 });
 return legacy?{schema:2,revision:records.length,records}:{schema:3,revision:records.length+pilots.length,records,pilotRecords:pilots};
}
function tag(h){
 const kind=h.result==="EXPERIMENT_PASSED"?(h.attempts.length===1?"firstpass":"repaired"):h.result==="BLOCKED"?"blocked":"failed";
 return "addition "+kind+(kind==="blocked"?" "+h.attempts.at(-1).stage.toLowerCase():"");
}
function cleanQuery(q){
 need(exact(q,["candidateSha","models","terms","limit"])&&sha(q.candidateSha)&&exact(q.models,roles)&&roles.every(r=>modelIds.includes(q.models[r]))&&dense(q.terms,3)&&q.terms.length>=1&&q.terms.every(t=>terms.includes(t))&&new Set(q.terms).size===q.terms.length&&Number.isSafeInteger(q.limit)&&q.limit>=1&&q.limit<=8,"invalid experience search");
 return {candidateSha:q.candidateSha,models:Object.fromEntries(roles.map(r=>[r,q.models[r]])),terms:[...q.terms],limit:q.limit};
}
// Trusted POSIX host, private dedicated directory and external 32-byte key.
// A single authenticated encrypted snapshot is transactionally replaced.
// No plaintext history or persistent FTS index. No model-selected storage access.
export function openMemoryV2({root,key,create=false}){
 need(process.platform!=="win32"&&typeof root==="string"&&isAbsolute(root)&&Buffer.isBuffer(key)&&key.length===32&&typeof create==="boolean","private POSIX memory and 32-byte key required");
 privateDir(root);const path=join(root,"memory-v2.sqlite");
 const secret=createHmac("sha256",key).update("G_MEMORY_V2_AES_GCM").digest();
 const aad=Buffer.from("G_MEMORY_V2_SNAPSHOT");
 if(create){const fd=openSync(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);closeSync(fd)}
 privateFile(path);checkSidecars(path);
 const db=new DatabaseSync(path,{allowExtension:false});let closed=false;
 function seal(v){
  const plain=Buffer.from(JSON.stringify(canonicalSnapshot(v)));need(plain.length<=MAX_BYTES,"memory size limit");
  const nonce=randomBytes(12),c=createCipheriv("aes-256-gcm",secret,nonce);c.setAAD(aad);
  return Buffer.concat([nonce,c.update(plain),c.final(),c.getAuthTag()]).toString("base64");
 }
 function unseal(payload){
  need(typeof payload==="string"&&payload.length<=Math.ceil((MAX_BYTES+28)/3)*4&&/^[A-Za-z0-9+/]+={0,2}$/.test(payload),"invalid encrypted snapshot");
  const b=Buffer.from(payload,"base64");need(b.length>=28&&b.toString("base64")===payload,"invalid encrypted snapshot");
  let plain;
  try{const d=createDecipheriv("aes-256-gcm",secret,b.subarray(0,12));d.setAAD(aad);d.setAuthTag(b.subarray(-16));plain=Buffer.concat([d.update(b.subarray(12,-16)),d.final()]);}catch{throw Error("memory authentication failed")}
  need(plain.length<=MAX_BYTES,"memory size limit");
  const parsed=JSON.parse(plain.toString("utf8")),v=canonicalSnapshot(parsed);
  need(JSON.stringify(v)===JSON.stringify(parsed),"noncanonical snapshot");return v;
 }
 function guard(){need(!closed,"memory closed");privateDir(root);privateFile(path);checkSidecars(path)}
 function verifySchema(){
  const rows=db.prepare("SELECT name,sql FROM sqlite_schema ORDER BY name LIMIT 2").all();
  need(rows.length===1&&rows[0].name==="memory"&&rows[0].sql===schema,"invalid memory database schema");
 }
 function raw(){
  const rows=db.prepare("SELECT id,payload FROM memory ORDER BY id LIMIT 2").all();
  need(rows.length===1&&rows[0].id===1,"missing or invalid memory snapshot");return rows[0].payload;
 }
 function read(){guard();verifySchema();return unseal(raw())}
 function transact(fn){
  guard();db.exec("BEGIN IMMEDIATE");
  try{verifySchema();const v=unseal(raw()),result=fn(v);db.exec("COMMIT");return result}catch(e){try{db.exec("ROLLBACK")}catch{}throw e}
 }
 function write(v){const r=db.prepare("UPDATE memory SET payload=? WHERE id=1").run(seal(v));need(r.changes===1,"memory write failed")}
 try{
  db.exec("PRAGMA busy_timeout=1000; PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA max_page_count=1024;");
  if(create){db.exec("BEGIN IMMEDIATE");db.exec(schema);db.prepare("INSERT INTO memory VALUES (1,?)").run(seal({schema:2,revision:0,records:[]}));db.exec("COMMIT")}
  read();
 }catch(e){db.close();secret.fill(0);throw e}
 function importHistory({source,id}){
  need(idOK(id)&&source&&typeof source.recover==="function","trusted history source required");
  const history=canonicalHistory(source.recover(id));
  return transact(v=>{
   need(v.revision<MAX&&!v.records.some(r=>r.id===id)&&!(v.pilotRecords??[]).some(r=>r.id===id),"duplicate or full memory");
   v.records.push({id,history});v.revision++;write(v);return freeze({id,revision:v.revision,authority:false});
  });
 }
 // Only a trusted controller may import completed receipts. Authentication
 // protects storage, not external execution provenance; never expose to models.
 function importPilotEvidence({source,id}){
  need(idOK(id)&&source&&typeof source.recoverPilot==="function","trusted pilot source required");
  const evidence=cleanPilotEvidence(source.recoverPilot(id));
  return transact(v=>{
   const pilots=v.pilotRecords??[],scope=JSON.stringify(evidence.identity);
   need(v.revision<MAX&&!v.records.some(r=>r.id===id)&&!pilots.some(r=>r.id===id||JSON.stringify(r.evidence.identity)===scope),"duplicate or full pilot memory");
   write({schema:3,revision:v.revision+1,records:v.records,pilotRecords:[...pilots,{id,evidence}]});
   return freeze({id,revision:v.revision+1,authority:false});
  });
 }
 function sharePilotEvidence(input){
  const v=read();
  return freeze({...pilotView(v.pilotRecords??[],input),revision:v.revision});
 }
 function recover(id){
  need(idOK(id),"invalid memory identity");
  const r=read().records.find(x=>x.id===id);need(r,"unknown memory identity");return freeze(r.history);
 }
 function search(input){
  const q=cleanQuery(input),v=read();
  const compatible=v.records.filter(r=>r.history.identity.candidateSha===q.candidateSha&&roles.every(role=>r.history.identity.models[role]===q.models[role]));
  const index=new DatabaseSync(":memory:",{allowExtension:false});
  let sessionIds;
  try{
   index.exec("CREATE VIRTUAL TABLE idx USING fts5(id UNINDEXED, tags)");
   const insert=index.prepare("INSERT INTO idx(id,tags) VALUES (?,?)");
   for(const r of compatible)insert.run(r.id,tag(r.history));
   sessionIds=index.prepare("SELECT id FROM idx WHERE idx MATCH ? ORDER BY rank,id LIMIT ?").all(q.terms.map(t=>'"'+t+'"').join(" AND "),q.limit).map(x=>x.id);
  }finally{index.close()}
  const records=new Map(compatible.map(r=>[r.id,r.history]));
  const experience=retrieveExperience({memory:{recover:id=>records.get(id)},sessionIds,candidateSha:q.candidateSha,models:q.models});
  return freeze({sessionIds,experience,revision:v.revision,authority:false,verified:false});
 }
 // Single authenticated snapshot, filtered before any retrieval or ranking.
 function knowledgeCases({candidateSha,models}){
  const q=cleanQuery({candidateSha,models,terms:["addition"],limit:8}),v=read();
  const cases=v.records.filter(r=>r.history.identity.candidateSha===q.candidateSha&&roles.every(role=>r.history.identity.models[role]===q.models[role])).map(r=>({
   id:r.id,kind:r.history.result==="EXPERIMENT_PASSED"?(r.history.attempts.length===1?"firstpass":"repaired"):r.history.result==="BLOCKED"?"blocked":"failed",
   stage:r.history.result==="BLOCKED"?r.history.attempts.at(-1).stage:null
  }));
  return freeze({revision:v.revision,cases,authority:false});
 }
 function exportBackup(){guard();verifySchema();const payload=raw();unseal(payload);return payload}
 function restoreBackup(payload){
  const restored=unseal(payload);
  return transact(v=>{need(v.revision===0,"restore requires empty memory");write(restored);return freeze({revision:restored.revision,authority:false})});
 }
 function close(){if(!closed){db.close();closed=true;secret.fill(0)}}
 return Object.freeze({importHistory,importPilotEvidence,sharePilotEvidence,recover,search,knowledgeCases,exportBackup,restoreBackup,close,status:()=>freeze({revision:read().revision,capacity:MAX,authority:false})});
}
