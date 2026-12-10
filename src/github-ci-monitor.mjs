// Experimental read-only adapter. Host policy and credentials are trusted, never model input.
import {createCIMonitor} from "./ci-monitor.mjs";
const ROOT="https://api.github.com";
const SHA=/^[a-f0-9]{40}$/;
const sha=v=>typeof v==="string"&&SHA.test(v);
const pos=v=>Number.isSafeInteger(v)&&v>0;
const check=(v,m)=>{if(!v)throw Error(m)};
const dense=(a,n)=>Array.isArray(a)&&a.length<=n&&Array.from({length:a.length},(_,i)=>Object.hasOwn(a,i)).every(Boolean);
const jobName=s=>typeof s==="string"&&s.length>0&&s.length<=120&&s.trim()===s&&!/[\x00-\x1f\x7f]/.test(s);
const branch=s=>typeof s==="string"&&/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(s)&&s.length<=120;
const state=new Set(["queued","in_progress","completed","waiting","requested","pending"]);
const terminal=new Set(["success","failure","cancelled","timed_out","action_required","neutral","skipped","stale","startup_failure"]);
async function json(res){
 check(res.ok,"GitHub read failed: "+res.status);
 check(res.body,"missing response body");
 const reader=res.body.getReader(),chunks=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;check(size<=2*1024*1024,"response too large");chunks.push(value)}}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
 return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}
export function createGitHubCIMonitor({owner,projects,token,fetchImpl=globalThis.fetch,timeoutMs=25000}={}){
 check(typeof owner==="string"&&/^[A-Za-z0-9-]{1,39}$/.test(owner),"invalid owner");
 check(projects&&typeof projects==="object"&&!Array.isArray(projects)&&typeof fetchImpl==="function","invalid host policy");
 check(token===undefined||typeof token==="string"&&/^[A-Za-z0-9_-]{20,512}$/.test(token),"invalid host token");
 check(pos(timeoutMs)&&timeoutMs<=30000,"invalid timeout");
 const policy=structuredClone(projects),keys=Object.keys(policy);
 const monitor=createCIMonitor({projects:keys});
 for(const p of keys){
  const c=policy[p];
  check(c&&branch(c.base)&&dense(c.workflows,10)&&c.workflows.length>0,"invalid workflow policy");
  const ids=new Set();
  for(const w of c.workflows){
   check(w&&pos(w.id)&&!ids.has(w.id)&&typeof w.path==="string"&&/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/.test(w.path)&&dense(w.jobs,40)&&w.jobs.length>0&&w.jobs.every(jobName)&&new Set(w.jobs).size===w.jobs.length,"invalid workflow configuration");
   ids.add(w.id);
  }
  check(c.workflows.reduce((n,w)=>n+w.jobs.length,0)<=40,"required job budget exceeded");
 }
 let busy=false;
 async function inspect(input){
  check(!busy,"adapter busy");busy=true;
  const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),timeoutMs);let requests=0;
  try{
   const t=structuredClone(input);
   check(t&&typeof t.project==="string"&&Object.hasOwn(policy,t.project)&&pos(t.pr)&&sha(t.headSha)&&sha(t.baseSha)&&sha(t.registrySha)&&t.headSha!==t.baseSha,"invalid task binding");
   const c=policy[t.project],repo=owner+"/"+t.project,required=c.workflows.flatMap(w=>w.jobs.map(n=>w.id+"/"+n));
   check(dense(t.requiredJobs,40)&&t.requiredJobs.length===required.length&&new Set(t.requiredJobs).size===required.length&&required.every(n=>t.requiredJobs.includes(n)),"required job policy mismatch");
   // Validate all task fields before network calls; missing evidence deliberately yields BLOCKED.
   monitor.decide(t,null);
   async function get(path){
    check(++requests<=52&&!abort.signal.aborted,"request budget or timeout exceeded");
    const headers={Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"};
    if(token!==undefined)headers.Authorization="Bearer "+token;
    return json(await fetchImpl(ROOT+path,{method:"GET",redirect:"error",credentials:"omit",headers,signal:abort.signal}));
   }
   const prefix="/repos/"+repo;
   async function binding(){
    const reg=await get("/repos/rabotattsbp-cpu/g-core/contents/G_REGISTRY.md?ref=main");
    check(reg.type==="file"&&reg.path==="G_REGISTRY.md"&&reg.sha===t.registrySha,"registry changed");
    const p=await get(prefix+"/pulls/"+t.pr),b=await get(prefix+"/branches/"+encodeURIComponent(c.base));
    check(p.number===t.pr&&p.state==="open"&&p.base?.repo?.full_name===repo&&p.head?.repo?.full_name===repo&&p.base.ref===c.base&&branch(p.head.ref)&&p.head.ref!==c.base&&p.base.sha===t.baseSha&&p.head.sha===t.headSha&&b.commit?.sha===t.baseSha,"stale or foreign pull request");
    return p.head.ref;
   }
   async function observe(w,headRef){
    const q=prefix+"/actions/workflows/"+w.id+"/runs?event=pull_request&head_sha="+t.headSha+"&per_page=100";
    const list=await get(q);
    // Ambiguous reruns (distinct IDs) are blocked, not resolved by guessing chronology.
    check(list.total_count===1&&dense(list.workflow_runs,100)&&list.workflow_runs.length===1,"missing or ambiguous run");
    const run=list.workflow_runs[0];
    check(run&&pos(run.id)&&pos(run.run_attempt)&&run.workflow_id===w.id&&run.path===w.path&&run.head_sha===t.headSha&&run.head_branch===headRef&&run.event==="pull_request"&&run.repository?.full_name===repo&&run.head_repository?.full_name===repo&&Array.isArray(run.pull_requests)&&run.pull_requests.some(p=>p.number===t.pr&&p.head?.sha===t.headSha&&p.base?.sha===t.baseSha)&&state.has(run.status)&&(run.status==="completed"?terminal.has(run.conclusion):run.conclusion==null),"invalid workflow binding");
    const data=await get(prefix+"/actions/runs/"+run.id+"/attempts/"+run.run_attempt+"/jobs?per_page=100");
    check(dense(data.jobs,100)&&data.total_count===data.jobs.length,"incomplete jobs");
    const ids=new Set(),names=new Set();
    const jobs=data.jobs.map(j=>{
     check(j&&pos(j.id)&&!ids.has(j.id)&&j.run_id===run.id&&j.run_attempt===run.run_attempt&&j.head_sha===t.headSha&&jobName(j.name)&&!names.has(j.name)&&state.has(j.status)&&(j.status==="completed"?terminal.has(j.conclusion):j.conclusion==null),"invalid job binding");
     ids.add(j.id);names.add(j.name);
     return {id:j.id,name:j.name,status:j.status,conclusion:j.conclusion??null};
    }).sort((a,b)=>a.id-b.id);
    return {id:run.id,workflowId:w.id,attempt:run.run_attempt,totalJobs:jobs.length,headSha:t.headSha,baseSha:t.baseSha,status:run.status,conclusion:run.conclusion??null,jobs};
   }
   const head=await binding(),runs=[];
   for(const w of c.workflows)runs.push(await observe(w,head));
   // Re-read every run and its attempt-specific job list; no stale success snapshot.
   const again=[];
   for(const w of c.workflows)again.push(await observe(w,head));
   check(JSON.stringify(runs)===JSON.stringify(again)&&await binding()===head&&!abort.signal.aborted,"CI or branch changed during observation");
   const observation={project:t.project,headSha:t.headSha,baseSha:t.baseSha,registrySha:t.registrySha,runs};
   return {proposal:monitor.decide(t,observation),requestCount:requests,source:"github-read-only-candidate"};
  }finally{clearTimeout(timer);busy=false}
 }
 return Object.freeze({inspect});
}
