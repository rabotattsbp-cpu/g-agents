import {mkdirSync,lstatSync,openSync,closeSync,writeFileSync,readSync,fsyncSync,fstatSync,opendirSync,constants} from "node:fs";
import {join,isAbsolute} from "node:path";
import {createHmac,timingSafeEqual} from "node:crypto";
const sha=x=>typeof x==="string"&&x.length===64&&/^[a-f0-9]+$/.test(x);
const idOK=x=>typeof x==="string"&&x.length>=1&&x.length<=80&&!/[^a-zA-Z0-9_-]/.test(x);
const integer=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const states=["EXPERIMENT_PASSED","EXPERIMENT_FAILED","BLOCKED"];
const stages=["Director","Developer","Inspector","BaselineSandbox","ReviewSandbox","ReplaySandbox"];
const diagnostic=/^(STOPPED|STAGE_REJECTED|model worker failed: (CONFIGURATION|MODE|ENDPOINT|RESPONSE_LIMIT|RESPONSE_SCHEMA|TOKEN_ACCOUNTING|PROPOSAL_SCHEMA|API_JSON|CONTENT_JSON|GENERATION_LIMIT|EXPRESSION_CHARSET|REVIEW_CASE|INVALID_JSON|TIMEOUT|WORKER_ERROR|UNCLASSIFIED))$/;
const models=["smollm2:135m","smollm2:360m","qwen2.5-coder:0.5b","qwen2.5-coder:1.5b"];
function privateDir(path){const s=lstatSync(path);if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077)!==0)throw Error("unsafe memory directory")}
function syncDir(path){const fd=openSync(path,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);try{fsyncSync(fd)}finally{closeSync(fd)}}
function exact(v,keys){if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k)))throw Error("invalid memory schema")}
function cleanAttempt(v,n){
 if(v?.state==="BLOCKED"){
  exact(v,["attempt","state","stage","diagnostic","sandboxRuns"]);
  if(v.attempt!==n||!stages.includes(v.stage)||typeof v.diagnostic!=="string"||v.diagnostic.trim()!==v.diagnostic||!diagnostic.test(v.diagnostic)||!integer(v.sandboxRuns,0,n===1?2:3))throw Error("invalid blocked attempt");
  return {attempt:n,state:v.state,stage:v.stage,diagnostic:v.diagnostic,sandboxRuns:v.sandboxRuns}
 }
 exact(v,["attempt","state","replayCases","replayMatched","expressionHash","baselineMatched","baselineCases","reviewMatched","reviewCases","sandboxRuns"]);
 if(v.attempt!==n||!states.slice(0,2).includes(v.state)||!sha(v.expressionHash)||v.baselineCases!==23||v.reviewCases!==4||v.replayCases!==(n===1?0:27)||v.sandboxRuns!==(n===1?2:3)||!integer(v.baselineMatched,0,23)||!integer(v.reviewMatched,0,4)||!integer(v.replayMatched,0,v.replayCases))throw Error("invalid measured attempt");
 const pass=v.baselineMatched===23&&v.reviewMatched===4&&v.replayMatched===v.replayCases;
 if(pass!==(v.state==="EXPERIMENT_PASSED"))throw Error("contradictory attempt");
 return {attempt:n,state:v.state,replayCases:v.replayCases,replayMatched:v.replayMatched,expressionHash:v.expressionHash,baselineMatched:v.baselineMatched,baselineCases:23,reviewMatched:v.reviewMatched,reviewCases:4,sandboxRuns:v.sandboxRuns}
}
function cleanStart(v){
 exact(v,["candidateSha","models","task"]);
 if(typeof v.candidateSha!=="string"||v.candidateSha.length!==40||/[^a-f0-9]/.test(v.candidateSha)||v.task!=="synthetic-addition-v1")throw Error("invalid experiment identity");
 exact(v.models,["Director","Developer","Inspector"]);
 if(!Object.values(v.models).every(x=>models.includes(x)))throw Error("invalid memory models");
 return {candidateSha:v.candidateSha,models:{Director:v.models.Director,Developer:v.models.Developer,Inspector:v.models.Inspector},task:v.task}
}
// Private POSIX host directory, independent external key, trusted ancestors required.
// A crash leaves an incomplete session permanently reserved; recovery is read-only.
export function openExperimentMemory(root,key){
 if(process.platform==="win32"||typeof root!=="string"||!isAbsolute(root)||!Buffer.isBuffer(key)||key.length!==32)throw Error("private POSIX memory and 32-byte key required");
 privateDir(root);const secret=Buffer.from(key);
 const mac=v=>createHmac("sha256",secret).update(JSON.stringify(v)).digest("hex");
 const pathFor=id=>{if(!idOK(id))throw Error("invalid session id");privateDir(root);return join(root,id)};
 function read(id){
  const dir=pathFor(id);privateDir(dir);const names=[];const entries=opendirSync(dir,{bufferSize:5});
  try{for(let e;(e=entries.readSync())!==null;){if(names.length===4)throw Error("memory record capacity exceeded");names.push(e.name)}}finally{entries.closeSync()}
  names.sort();
  if(names.length<1||names.length>4||!names.every((n,i)=>n===String(i)+".json"))throw Error("invalid memory record sequence");
  const records=[];let previous=null;
  for(let i=0;i<names.length;i++){
   const fd=openSync(join(dir,names[i]),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   let v;try{const st=fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.size>8192)throw Error("unsafe memory record");const buf=Buffer.alloc(8193);let n=0;while(n<buf.length){const got=readSync(fd,buf,n,buf.length-n,null);if(got===0)break;n+=got}if(n>8192)throw Error("memory record capacity exceeded");v=JSON.parse(buf.subarray(0,n).toString("utf8"))}finally{closeSync(fd)}
   exact(v,["body","mac"]);exact(v.body,["session","seq","previous","type","data"]);
   if(!sha(v.mac)||!timingSafeEqual(Buffer.from(v.mac,"hex"),Buffer.from(mac(v.body),"hex"))||v.body.session!==id||v.body.seq!==i||v.body.previous!==previous)throw Error("memory authentication failed");
   const b=v.body;let data;
   if(i===0&&b.type==="start")data=cleanStart(b.data);
   else if(b.type==="attempt"&&i<=2&&records[0].type==="start"&&(i===1||records[1].data.state==="EXPERIMENT_FAILED"))data=cleanAttempt(b.data,i);
   else if(b.type==="finish"&&i===names.length-1&&i>=2&&records[i-1].type==="attempt"){
    exact(b.data,["state"]);if(b.data.state!==records[i-1].data.state)throw Error("inconsistent terminal state");data={state:b.data.state}
   }else throw Error("invalid memory transition");
   if(JSON.stringify(data)!==JSON.stringify(b.data))throw Error("noncanonical memory record");
   records.push({type:b.type,data});previous=v.mac;
  }
  return {records,previous}
 }
 function write(id,seq,previous,type,data){
  const dir=pathFor(id);privateDir(dir);const body={session:id,seq,previous,type,data};
  const signature=mac(body),fd=openSync(join(dir,seq+".json"),"wx",0o600);
  try{writeFileSync(fd,JSON.stringify({body,mac:signature})+"\n");fsyncSync(fd)}finally{closeSync(fd)}
  syncDir(dir);return signature
 }
 function begin(id,identity){
  const data=cleanStart(identity),dir=pathFor(id);mkdirSync(dir,{mode:0o700});syncDir(root);
  let seq=1,previous=write(id,0,null,"start",data),last=null,closed=false;
  return Object.freeze({
   attempt(v){if(closed||seq>2||(last&&last.state!=="EXPERIMENT_FAILED"))throw Error("invalid memory transition");const clean=cleanAttempt(v,seq);previous=write(id,seq,previous,"attempt",clean);seq++;last=clean},
   finish(state){if(closed||!last||last.state!==state)throw Error("invalid memory finish");write(id,seq,previous,"finish",{state});closed=true}
  })
 }
 function recover(id){const {records}=read(id);return structuredClone({state:records.at(-1).type==="finish"?"HISTORICAL_COMPLETE":"BLOCKED_INCOMPLETE",identity:records[0].data,attempts:records.filter(x=>x.type==="attempt").map(x=>x.data),result:records.at(-1).type==="finish"?records.at(-1).data.state:null})}
 return Object.freeze({begin,recover})
}

// Shared historical schema validation; existing memory behavior is unchanged.
export {cleanStart,cleanAttempt};
