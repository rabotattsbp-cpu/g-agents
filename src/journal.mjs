import {openSync,closeSync,readFileSync,writeFileSync,fsyncSync,renameSync,unlinkSync,lstatSync,fstatSync,constants} from "node:fs";
import {join,isAbsolute} from "node:path";
import {randomUUID,createHash} from "node:crypto";
import {createOrchestrator} from "./orchestrator.mjs";
const MAX=4*1024*1024,MAX_EVENTS=10000;
const dense=(v,max)=>Array.isArray(v)&&v.length<=max&&Array.from({length:v.length},(_,i)=>Object.hasOwn(v,i)).every(Boolean);
const fields={
 "Director:plan":["id","project","baseSha","registrySha","goal","paths","risk","checks"],
 "Developer:start":["id","baseSha"],
 "Developer:submit":["id","baseSha","headSha","pr","changedPaths"],
 "Inspector:review":["id","baseSha","headSha","verdict","evidence","independent","compatibility","stress","reason"],
 "Director:reopen":["id","baseSha","reason"]
};
function normalize(role,action,input){
 const key=role+":"+action;
 if(!Object.hasOwn(fields,key)||!input||typeof input!=="object")throw Error("unsupported command");
 const out={};
 for(const k of fields[key])if(Object.hasOwn(input,k)){
  if(k==="evidence"){
   if(!dense(input[k],1000))throw Error("invalid evidence");
   out[k]=input[k].map(e=>{if(!e||typeof e!=="object")throw Error("invalid evidence");return Object.fromEntries(["check","headSha","result","runId"].map(p=>{if(typeof e[p]!=="string"||e[p].length>2000)throw Error("invalid evidence field");return [p,e[p]]}))});
   }else{
   const v=input[k];
   if(["paths","checks","changedPaths"].includes(k)){
    if(!dense(v,100)||!v.every(x=>typeof x==="string"&&x.length<=2000))throw Error("invalid list");
   }else if(["independent","compatibility","stress"].includes(k)){
    if(typeof v!=="boolean")throw Error("invalid flag");
   }else if(k==="pr"){
    if(!Number.isSafeInteger(v))throw Error("invalid PR");
   }else if(typeof v!=="string"||v.length>2000)throw Error("invalid text field");
   out[k]=v;
  }
 }
 return JSON.parse(JSON.stringify(out));
}
const digest=events=>createHash("sha256").update(JSON.stringify(events)).digest("hex");
// POSIX-only local prototype. Caller must provision a trusted, owner-only directory
// outside repositories and cloud-synced folders. Hash detects corruption, not tampering.
export function openJournal(directory){
 if(process.platform==="win32"||typeof directory!=="string"||!isAbsolute(directory))throw Error("absolute private POSIX directory required");
 function checkDirectory(){const dir=lstatSync(directory);if(!dir.isDirectory()||(dir.mode&0o077)!==0||dir.uid!==process.getuid())throw Error("private owner-only directory required")}
 checkDirectory();
 const file=join(directory,"journal.json"),lock=join(directory,"journal.lock");
 function load(){
  checkDirectory();let fd;
  try{fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)}catch(e){if(e.code==="ENOENT")return {events:[],engine:createOrchestrator()};throw e}
  try{
   const st=fstatSync(fd);
   if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&0o077)!==0||st.size>MAX)throw Error("unsafe journal file");
   const raw=JSON.parse(readFileSync(fd,"utf8"));
   if(raw.schema!==1||!Array.isArray(raw.events)||raw.events.length>MAX_EVENTS||digest(raw.events)!==raw.digest)throw Error("journal integrity check failed");
   const engine=createOrchestrator();
   for(const event of raw.events){
    if(!event||Array.isArray(event)||Object.keys(event).length!==3||!["role","action","input"].every(k=>Object.hasOwn(event,k))||typeof event.role!=="string"||typeof event.action!=="string")throw Error("invalid event");
    const normalized=normalize(event.role,event.action,event.input);
    if(JSON.stringify(normalized)!==JSON.stringify(event.input))throw Error("noncanonical journal event");
    engine.act(event.role,event.action,normalized);
   }
   return {events:raw.events,engine};
  }finally{closeSync(fd)}
 }
 function save(events){
  const payload=JSON.stringify({schema:1,events,digest:digest(events)})+"\n";
  if(events.length>MAX_EVENTS||Buffer.byteLength(payload)>MAX)throw Error("journal capacity exceeded");
  const temp=join(directory,"journal-"+randomUUID()+".tmp");let fd,renamed=false;
  try{
   fd=openSync(temp,"wx",0o600);writeFileSync(fd,payload,"utf8");fsyncSync(fd);closeSync(fd);fd=undefined;
   renameSync(temp,file);renamed=true;
   const d=openSync(directory,constants.O_RDONLY|constants.O_DIRECTORY);try{fsyncSync(d)}finally{closeSync(d)}
  }finally{if(fd!==undefined)closeSync(fd);if(!renamed)try{unlinkSync(temp)}catch(e){if(e.code!=="ENOENT")throw e}}
 }
 function act(role,action,input){
  checkDirectory();const fd=openSync(lock,"wx",0o600);
  try{
   const {events,engine}=load(),normalized=normalize(role,action,input);
   const result=engine.act(role,action,normalized);
   save([...events,{role,action,input:normalized}]);return result;
  }finally{closeSync(fd);unlinkSync(lock)}
 }
 // A restored VERIFIED state is historical, not proof that remote SHA/CI is still current.
 return Object.freeze({act,get:id=>load().engine.get(id),history:()=>load().engine.history()});
}
