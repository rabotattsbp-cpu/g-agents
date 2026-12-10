const SHA=/^[a-f0-9]{40}$/;
const ID=/^[a-zA-Z0-9_-]{1,80}$/;
const risks=Object.freeze({small:2,medium:2,large:2,critical:3});
const need=(ok,message)=>{if(!ok)throw new Error(message)};
const string=(v)=>typeof v==="string"&&v.trim().length>0&&v.length<=2000;
const sha=v=>typeof v==="string"&&SHA.test(v);
const dense=(v,max)=>Array.isArray(v)&&v.length<=max&&Array.from({length:v.length},(_,i)=>Object.hasOwn(v,i)).every(Boolean);
const uniqueStrings=v=>dense(v,100)&&v.length>0&&v.every(string)&&new Set(v).size===v.length;
// Portable exact paths only. Reject case aliases, Windows device names and sensitive metadata.
const validPath=p=>{
 if(!string(p)||p.length>240||/[^A-Za-z0-9._/-]/.test(p))return false;
 const parts=p.toLowerCase().split("/");
 if(parts.some(s=>!s||s==="."||s===".."||s.endsWith(".")||s===".git"||s.startsWith(".env")||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(s)))return false;
 return !parts.some((s,i)=>s===".github"&&(parts[i+1]==="workflows"||i===parts.length-1));
};
const uniquePaths=v=>uniqueStrings(v)&&v.every(validPath)&&new Set(v.map(p=>p.toLowerCase())).size===v.length;
const copy=x=>structuredClone(x);
export function createOrchestrator(){
 const tasks=new Map(),journal=[];
 function get(id){const t=tasks.get(id);need(t,"unknown task");return t}
 function commit(t,role,event){tasks.set(t.id,copy(t));journal.push({seq:journal.length+1,taskId:t.id,role,event,state:t.state,headSha:t.headSha??null});return copy(t)}
 function act(role,action,input){
  need(input&&typeof input==="object","input required");
  if(role==="Director"&&action==="plan"){
   const {id,project,baseSha,registrySha,goal,paths,risk,checks}=input;
   need(typeof id==="string"&&ID.test(id)&&!tasks.has(id),"invalid or duplicate task ID");
   need(typeof project==="string"&&/^g-[a-z0-9-]+$/.test(project)&&sha(baseSha)&&sha(registrySha)&&string(goal),"invalid task identity");
   need(uniquePaths(paths)&&uniqueStrings(checks),"invalid scope or checks");
   need(typeof risk==="string"&&Object.hasOwn(risks,risk),"unknown risk: classify critical before planning");
   return commit({id,project,baseSha,registrySha,goal,paths:copy(paths),risk,checks:copy(checks),state:"PLANNED"},role,action)
  }
  const t=copy(get(input.id));
  if(role==="Developer"&&action==="start"){
   need(t.state==="PLANNED"&&input.baseSha===t.baseSha,"invalid start or stale base");t.state="IN_PROGRESS";
  }else if(role==="Developer"&&action==="submit"){
   need(t.state==="IN_PROGRESS"&&sha(input.headSha)&&input.headSha!==t.baseSha,"invalid submission");
   need(input.baseSha===t.baseSha&&uniquePaths(input.changedPaths)&&input.changedPaths.every(p=>t.paths.includes(p)),"stale base or out of scope");
   need(typeof input.pr==="number"&&Number.isSafeInteger(input.pr)&&input.pr>0,"invalid PR");
   t.headSha=input.headSha;t.pr=input.pr;t.changedPaths=copy(input.changedPaths);t.state="REVIEW";delete t.review;
  }else if(role==="Inspector"&&action==="review"){
   need(t.state==="REVIEW"&&input.headSha===t.headSha&&input.baseSha===t.baseSha,"stale review");
   need(["PASS","FAIL","BLOCKED"].includes(input.verdict),"invalid verdict");
   if(input.verdict==="PASS"){
    need(dense(input.evidence,1000),"missing evidence");
    const e=input.evidence;
    need(e.every(x=>x&&t.checks.includes(x.check)&&x.headSha===t.headSha&&x.result==="success"&&string(x.runId)),"invalid evidence");
    need(new Set(e.map(x=>JSON.stringify([x.check,x.runId]))).size===e.length,"duplicate evidence");
    for(const c of t.checks)need(e.filter(x=>x.check===c).length>=risks[t.risk],"insufficient runs");
    need(input.independent===true&&input.compatibility===true,"missing independent review or compatibility");
    if(t.risk==="critical")need(input.stress===true,"missing stress tests");
    t.state="VERIFIED";
   }else{need(string(input.reason),"reason required");t.state=input.verdict==="FAIL"?"IN_PROGRESS":"BLOCKED"}
   t.review={verdict:input.verdict,headSha:input.headSha,reason:input.reason??null};
  }else if(role==="Director"&&action==="reopen"){
   need(t.state==="BLOCKED"&&input.baseSha===t.baseSha&&string(input.reason),"invalid reopen");t.state="IN_PROGRESS";delete t.review;
  }else{throw new Error("forbidden action")}
  return commit(t,role,action)
 }
 return Object.freeze({act,get:id=>copy(get(id)),history:()=>copy(journal)})
}
