// Read-only public GitHub evidence collector. Candidate evidence only, not a PASS decision.
// Host configuration is trusted; task and API fields cannot choose endpoints or credentials.
const ROOT="https://api.github.com";
const SHA=/^[a-f0-9]{40}$/;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const check=(v,m)=>{if(!v)throw Error(m)};
const MAX_BYTES=2*1024*1024;
async function readJson(response){
 check(response.ok,"GitHub request failed: "+response.status);
 check(response.body,"missing response body");
 const reader=response.body.getReader(),chunks=[];let total=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;check(total<=MAX_BYTES,"GitHub response exceeds limit");chunks.push(value)}}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
 return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}
export function createGitHubEvidence({owner,projects,fetchImpl=globalThis.fetch,timeoutMs=12000,maxRuns=8}){
 check(typeof owner==="string"&&/^[a-zA-Z0-9-]{1,39}$/.test(owner),"invalid owner");
 check(projects&&typeof projects==="object"&&typeof fetchImpl==="function","configuration required");
 check(positive(timeoutMs)&&timeoutMs<=30000&&positive(maxRuns)&&maxRuns<=10,"invalid limits");
 const config=structuredClone(projects);
 async function collect(task){
  check(task&&typeof task.project==="string"&&/^g-[a-z0-9-]+$/.test(task.project)&&Object.hasOwn(config,task.project),"project not allowed");
  check(positive(task.pr)&&SHA.test(task.headSha||"")&&SHA.test(task.baseSha||"")&&task.headSha!==task.baseSha,"invalid task binding");
  check(Array.isArray(task.checks)&&task.checks.length>0&&task.checks.length<=10&&new Set(task.checks).size===task.checks.length,"invalid checks");
  const policy=config[task.project],repo=owner+"/"+task.project;
  check(policy&&policy.checks&&typeof policy.base==="string"&&/^[a-zA-Z0-9_-]+$/.test(policy.base),"invalid project policy");
  const rules=task.checks.map(name=>{
   check(typeof name==="string"&&Object.hasOwn(policy.checks,name),"unconfigured check");
   const rule=policy.checks[name];
   check(rule&&positive(rule.workflowId)&&typeof rule.path==="string"&&/^\.github\/workflows\/[a-zA-Z0-9_.-]+\.ya?ml$/.test(rule.path)&&Array.isArray(rule.jobs)&&rule.jobs.length>0&&rule.jobs.length<=20&&rule.jobs.every(x=>typeof x==="string"&&x.length>0)&&new Set(rule.jobs).size===rule.jobs.length,"invalid check configuration");
   return [name,rule]
  });
  const control=new AbortController(),timer=setTimeout(()=>control.abort(),timeoutMs);let requests=0;
  async function get(path){
   check(++requests<=32,"GitHub request budget exceeded");
   const res=await fetchImpl(ROOT+"/repos/"+repo+path,{method:"GET",redirect:"error",credentials:"omit",headers:{Accept:"application/vnd.github+json"},signal:control.signal});
   return readJson(res)
  }
  async function current(){
   const p=await get("/pulls/"+task.pr),b=await get("/branches/"+encodeURIComponent(policy.base));
   check(p.number===task.pr&&p.state==="open"&&p.base?.repo?.full_name===repo&&p.head?.repo?.full_name===repo&&p.base.ref===policy.base&&p.head.ref!==policy.base&&p.base.sha===task.baseSha&&p.head.sha===task.headSha&&b.commit?.sha===task.baseSha,"stale or foreign pull request")
  }
  try{
   await current();const evidence=[];
   for(const [name,rule] of rules){
    const q="/actions/workflows/"+rule.workflowId+"/runs?event=pull_request&head_sha="+task.headSha+"&per_page="+maxRuns;
    const runs=await get(q);check(Array.isArray(runs.workflow_runs)&&runs.workflow_runs.length<=maxRuns,"invalid run list");
    const seen=new Set();
    for(const run of runs.workflow_runs){
     if(!positive(run.id)||seen.has(run.id)||!positive(run.run_attempt)||run.workflow_id!==rule.workflowId||run.path!==rule.path||run.head_sha!==task.headSha||run.event!=="pull_request"||run.status!=="completed"||run.conclusion!=="success"||!Array.isArray(run.pull_requests)||!run.pull_requests.some(p=>p.number===task.pr&&p.head?.sha===task.headSha&&p.base?.sha===task.baseSha))continue;
     seen.add(run.id);
     const jobs=await get("/actions/runs/"+run.id+"/attempts/"+run.run_attempt+"/jobs?per_page=100");
     check(Array.isArray(jobs.jobs)&&Number.isSafeInteger(jobs.total_count)&&jobs.total_count===jobs.jobs.length&&jobs.jobs.length<=100,"incomplete job list");
     if(rule.jobs.every(name=>{const found=jobs.jobs.filter(j=>j.name===name);return found.length===1&&found[0].run_id===run.id&&found[0].status==="completed"&&found[0].conclusion==="success"}))evidence.push({check:name,headSha:task.headSha,result:"success",runId:String(run.id)});
    }
   }
   await current();
   return {evidence,source:"github-public-api",headSha:task.headSha,baseSha:task.baseSha,requestCount:requests};
  }finally{clearTimeout(timer)}
 }
 return Object.freeze({collect});
}
