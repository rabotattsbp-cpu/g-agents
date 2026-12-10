import {createLocalModelRunner} from "./model-runner.mjs";
const roles=Object.freeze(["Director","Developer","Inspector"]);
const allowed=Object.freeze(["smollm2:135m","smollm2:360m","qwen2.5-coder:0.5b","qwen2.5-coder:1.5b"]);
// Host-only configuration. No model-selected provider, shared context, tools or release authority.
export function createRoleRuntime({models,port=11434,maxAttempts=2,maxTokens=256,contextTokens=1024,timeoutMs=90000,createRunner=createLocalModelRunner}={}){
 if(!models||Object.keys(models).length!==3||!roles.every(role=>Object.hasOwn(models,role)&&allowed.includes(models[role])))throw Error("invalid role model policy");
 if(![1,2].includes(maxAttempts)||!Number.isSafeInteger(maxTokens)||maxTokens<16||maxTokens>256||typeof createRunner!=="function")throw Error("invalid role budget");
 const policy=Object.freeze(Object.fromEntries(roles.map(role=>[role,models[role]])));
 const runners=Object.fromEntries(roles.map(role=>[role,createRunner({port,model:policy[role],maxCalls:maxAttempts,maxTokens,contextTokens,timeoutMs})]));
 let active=false,stopped=false,attempted=0;
 const counts=Object.fromEntries(roles.map(role=>[role,0]));
 async function call(role,mode,task){
  if(!roles.includes(role)||typeof task!=="string"||!task.trim()||Buffer.byteLength(task)>4096)throw Error("invalid role request");
  if(active||stopped||counts[role]>=maxAttempts||attempted>=3*maxAttempts)throw Error("role runtime busy, stopped or exhausted");
  active=true;attempted++;counts[role]++;
  try{
   const r=runners[role],p=await (mode==="expression"?r.proposeExpression(task):mode==="review"?r.proposeReview(task):r.propose(role,task));
   if(stopped)throw Error("role runtime stopped");
   const kind=mode==="expression"?"untrusted-expression":mode==="review"?"untrusted-review-case":"untrusted-proposal";
   if(p?.role!==role||p.kind!==kind||p.model!==policy[role]||typeof p.summary!=="string"||!p.summary.trim()||Buffer.byteLength(p.summary)>4096)throw Error("role response identity mismatch");
   return Object.freeze({...p})
  }finally{active=false}
 }
 return Object.freeze({
  propose:(role,task)=>call(role,"proposal",task),
  proposeExpression:task=>call("Developer","expression",task),
  proposeReview:task=>call("Inspector","review",task),
  stop(){stopped=true;for(const role of roles)runners[role].stop()},
  status(){return Object.freeze({models:policy,attempted,remaining:3*maxAttempts-attempted,counts:Object.freeze({...counts}),maxRequestedGeneratedTokens:3*maxAttempts*maxTokens,active,stopped})}
 });
}
