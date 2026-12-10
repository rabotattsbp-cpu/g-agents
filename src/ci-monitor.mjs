// Experimental deterministic CI Monitor. No credentials, writes, execution or release authority.
const SHA=/^[a-f0-9]{40}$/;
const ID=/^[a-zA-Z0-9_-]{1,80}$/;
const check=(v,m)=>{if(!v)throw Error(m)};
const sha=v=>typeof v==="string"&&SHA.test(v);
const pos=v=>Number.isSafeInteger(v)&&v>0;
const risks=Object.freeze({critical:0,large:1,medium:2,small:3});
const status=new Set(["queued","in_progress","completed","waiting","requested","pending"]);
const terminal=new Set(["success","failure","cancelled","timed_out","action_required","neutral","skipped","stale","startup_failure"]);
const dense=(v,max)=>Array.isArray(v)&&v.length<=max&&Array.from({length:v.length},(_,i)=>Object.hasOwn(v,i)).every(Boolean);
const name=s=>typeof s==="string"&&s.trim()===s&&s.length>0&&s.length<=120&&!/[\x00-\x1f\x7f]/.test(s);
const key=(workflowId,job)=>workflowId+"/"+job;
const qualified=s=>{if(typeof s!=="string")return false;const i=s.indexOf("/"),id=s.slice(0,i);return i>0&&pos(Number(id))&&String(Number(id))===id&&name(s.slice(i+1));};
const names=v=>dense(v,40)&&v.length>0&&v.every(qualified)&&new Set(v).size===v.length;
const incompatibleWithSuccess=new Set(["failure","cancelled","timed_out","action_required","stale","startup_failure"]);
export function createCIMonitor({projects, maxRepairs=2, maxTasks=100}={}){
 check(dense(projects,100)&&projects.length>0&&projects.every(p=>typeof p==="string"&&/^g-[a-z0-9-]{1,70}$/.test(p))&&new Set(projects).size===projects.length,"invalid project policy");
 check(Number.isSafeInteger(maxRepairs)&&maxRepairs>=0&&maxRepairs<=3&&pos(maxTasks)&&maxTasks<=100,"invalid limits");
 const allowed=new Set(projects);
 function decide(t,obs){
  check(t&&typeof t.id==="string"&&ID.test(t.id)&&allowed.has(t.project)&&sha(t.headSha)&&sha(t.baseSha)&&sha(t.registrySha)&&t.headSha!==t.baseSha&&typeof t.risk==="string"&&Object.hasOwn(risks,t.risk)&&names(t.requiredJobs)&&Number.isSafeInteger(t.repairs)&&t.repairs>=0&&t.repairs<=maxRepairs,"invalid approved task");
  const result=(action,reason,extra={})=>Object.freeze({role:"CI Monitor",kind:"untrusted-action-proposal",taskId:t.id,project:t.project,headSha:t.headSha,baseSha:t.baseSha,registrySha:t.registrySha,action,reason,...extra});
  // Evidence must be independently retrieved by a host; input is never authentication.
  if(!obs||obs.project!==t.project||obs.headSha!==t.headSha||obs.baseSha!==t.baseSha||obs.registrySha!==t.registrySha)return result("BLOCKED","missing or stale binding");
  if(!dense(obs.runs,40)||obs.runs.length===0)return result("BLOCKED","missing or incomplete runs");
  const ids=new Set(),workflows=new Set(),jobs=new Map();
  for(const run of obs.runs){
   if(!run||!pos(run.id)||ids.has(run.id)||!pos(run.workflowId)||workflows.has(run.workflowId)||!pos(run.attempt)||run.headSha!==t.headSha||run.baseSha!==t.baseSha||!status.has(run.status)||!dense(run.jobs,100))return result("BLOCKED","invalid run evidence");
   ids.add(run.id);workflows.add(run.workflowId);
   const active=run.status!=="completed", local=new Set();
   if(!Number.isSafeInteger(run.totalJobs)||run.totalJobs<0||run.totalJobs>100||run.totalJobs!==run.jobs.length)return result("BLOCKED","incomplete job evidence");
   if(active?run.conclusion!=null:!terminal.has(run.conclusion)||run.jobs.length===0)return result("BLOCKED","contradictory or invalid run");
   for(const j of run.jobs){
    if(!j||!name(j.name)||local.has(j.name)||!status.has(j.status))return result("BLOCKED","invalid or ambiguous job evidence");
    local.add(j.name);
    if(j.status==="completed"? !terminal.has(j.conclusion):j.conclusion!=null)return result("BLOCKED","contradictory job state");
    if(active)continue;
    if(j.status!=="completed"||jobs.has(key(run.workflowId,j.name)))return result("BLOCKED","invalid or ambiguous terminal job");
    if(run.conclusion==="success"&&incompatibleWithSuccess.has(j.conclusion))return result("BLOCKED","successful run contains failed job");
    jobs.set(key(run.workflowId,j.name),{name:j.name,workflowId:run.workflowId,attempt:run.attempt,conclusion:j.conclusion,runId:run.id,runConclusion:run.conclusion});
   }
  }
  if(obs.runs.some(r=>r.status!=="completed"))return result("WAIT","active CI; do not duplicate");
  if(t.requiredJobs.some(n=>!jobs.has(n)))return result("BLOCKED","required job missing");
  const required=t.requiredJobs.map(n=>[n,jobs.get(n)]);
  const failed=required.filter(([,j])=>["failure","timed_out"].includes(j.conclusion));
  if(failed.length){
   // A failed job is not a verified code defect. Delegate diagnosis, never blindly retry.
   if(t.repairs>=maxRepairs)return result("BLOCKED","repair budget exhausted");
   return result("DIAGNOSE","required job failed; Developer must confirm cause", {failedJobs:Object.freeze(failed.map(([,j])=>Object.freeze({name:j.name,workflowId:j.workflowId,runId:j.runId,attempt:j.attempt})))});
  }
  if(required.some(([,j])=>j.conclusion!=="success"||j.runConclusion!=="success")||obs.runs.some(r=>r.conclusion!=="success"))return result("BLOCKED","non-success terminal evidence");
  return result("INSPECT","candidate CI success; independent Inspector required");
 }
 function queue(entries){
  check(dense(entries,maxTasks),"queue exceeds budget");
  const seen=new Set(),candidates=new Set();
  const result=entries.map(e=>{
   check(e&&e.task&&!seen.has(e.task.id),"duplicate task");
   const proposal=decide(e.task,e.observation),candidate=e.task.project+"/"+e.task.headSha;
   check(!candidates.has(candidate),"duplicate candidate");
   seen.add(e.task.id);candidates.add(candidate);
   return {proposal,risk:risks[e.task.risk]};
  });
  const order={DIAGNOSE:0,INSPECT:1,BLOCKED:2,WAIT:3};
  return Object.freeze(result.sort((a,b)=>a.risk-b.risk||order[a.proposal.action]-order[b.proposal.action]||(a.proposal.taskId<b.proposal.taskId?-1:a.proposal.taskId>b.proposal.taskId?1:0)).map(x=>x.proposal));
 }
 return Object.freeze({decide,queue});
}
