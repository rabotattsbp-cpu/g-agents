import {MODEL_MANIFESTS} from "./engine-policy-v2.mjs";
const small="qwen2.5-coder:1.5b",large="qwen3:4b-instruct";
const models=[small,large],sha=v=>typeof v==="string"&&v.length===40&&/^[a-f0-9]+$/.test(v);
const exact=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const need=(v,m)=>{if(!v)throw Error(m)};
const dense=(a,n)=>Array.isArray(a)&&a.length===n&&Array.from({length:n},(_,i)=>Object.hasOwn(a,i)).every(Boolean);
const freeze=v=>{if(v&&typeof v==="object"){for(const x of Object.values(v))freeze(x);Object.freeze(v)}return v};
const integer=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
export const LEARNING_TRAINING_SHA="5f0d524cfa6d4ea4e22cc29e8d4ae73aac45c012";
export const LEARNING_TRAINING_RUN=48495612728;
export const learningTasks=Object.freeze(["repair-scaled-sum-square","repair-shifted-product","repair-linear-offset"]);
const allowedStatus=["PASS","FORMAL_MISMATCH","PROOF_REJECTED","MODEL_REJECTED","REVIEW_BLOCKED","SANDBOX_FAILED"];
// Only a trusted host may provide CI observations. Validation is not authentication.
// Select strategy from three complete, model-bound historical pairs, never raw model text.
export function deriveLearningPolicy({training,candidateSha,registrySha}){
 need(sha(candidateSha)&&sha(registrySha)&&candidateSha!==LEARNING_TRAINING_SHA&&dense(training,6),"invalid learning context or incomplete training");
 const seen=new Set(),rows=[];
 for(const x of training){
  need(exact(x,["candidateSha","manifest","model","pass","direct","guided","combined","total","requests","elapsedMs","authority"])&&x.candidateSha===LEARNING_TRAINING_SHA&&models.includes(x.model)&&x.manifest===MODEL_MANIFESTS[x.model]&&integer(x.pass,1,3)&&x.total===3&&x.requests===9&&x.authority===false&&integer(x.direct,0,3)&&integer(x.guided,0,3)&&integer(x.combined,Math.max(x.direct,x.guided),Math.min(3,x.direct+x.guided))&&integer(x.elapsedMs,1,1200000),"invalid training observation");
  const key=x.model+"/"+x.pass;need(!seen.has(key),"duplicate training pass");seen.add(key);rows.push({...x});
 }
 const a=rows.filter(x=>x.model===small),b=rows.filter(x=>x.model===large);
 need(a.length===3&&b.length===3,"missing training pair");
 // Require the stronger direct arm to solve every case; no inferred per-task nonregression from totals.
 const eligible=b.every(x=>x.direct===3)&&a.every(x=>x.direct<3);
 return freeze({candidateSha,registrySha,trainingSha:LEARNING_TRAINING_SHA,trainingRun:LEARNING_TRAINING_RUN,baseline:small,candidate:large,strategy:eligible?"DIRECT_FORMAL_REPAIR":"NO_CANDIDATE",training:{baseline:a.reduce((n,x)=>n+x.direct,0),candidate:b.reduce((n,x)=>n+x.direct,0),total:9},authority:false,verified:false,automaticPromotion:false});
}
export function evaluateLearningPolicy({policy,observations,currentContext}){
 need(exact(currentContext,["candidateSha","registrySha"])&&sha(currentContext.candidateSha)&&sha(currentContext.registrySha)&&policy?.candidateSha===currentContext.candidateSha&&policy.registrySha===currentContext.registrySha&&policy.trainingSha===LEARNING_TRAINING_SHA&&policy.trainingRun===LEARNING_TRAINING_RUN&&policy.strategy==="DIRECT_FORMAL_REPAIR"&&policy.baseline===small&&policy.candidate===large&&policy.authority===false&&policy.verified===false&&policy.automaticPromotion===false&&dense(observations,6),"stale or invalid learning trial");
 const map=new Map();
 for(const x of observations){
  need(exact(x,["candidateSha","registrySha","trainingSha","model","manifest","pass","rows","requests","elapsedMs","peakMiB","authority"])&&x.candidateSha===currentContext.candidateSha&&x.registrySha===currentContext.registrySha&&x.trainingSha===LEARNING_TRAINING_SHA&&models.includes(x.model)&&x.manifest===MODEL_MANIFESTS[x.model]&&integer(x.pass,1,3)&&x.requests===6&&integer(x.elapsedMs,1,1200000)&&integer(x.peakMiB,1,5120)&&x.authority===false&&dense(x.rows,3),"invalid holdout observation");
  const seen=new Set();
  for(const row of x.rows){
   need(exact(row,["id","status","formal","baseMatched","reviewMatched"])&&learningTasks.includes(row.id)&&!seen.has(row.id)&&allowedStatus.includes(row.status)&&typeof row.formal==="boolean"&&integer(row.baseMatched,0,28)&&integer(row.reviewMatched,0,4),"invalid holdout task");
   need(row.status==="PASS"?(row.formal&&row.baseMatched===28&&row.reviewMatched===4):!(row.formal&&row.baseMatched===28&&row.reviewMatched===4),"contradictory holdout evidence");
   if(!row.formal)need(row.baseMatched===0&&row.reviewMatched===0,"unproved expression cannot execute");
   seen.add(row.id);
  }
  const key=x.model+"/"+x.pass;need(!map.has(key),"duplicate holdout pass");map.set(key,x);
 }
 let baseline=0,candidate=0;const regressions=[];let healthy=true,withinMemory=true;
 for(let pass=1;pass<=3;pass++){
  const a=map.get(small+"/"+pass),b=map.get(large+"/"+pass);need(a&&b,"missing holdout pair");
  withinMemory&&=b.peakMiB<=4096;
  for(const id of learningTasks){
   const x=a.rows.find(r=>r.id===id),y=b.rows.find(r=>r.id===id);
   baseline+=Number(x.status==="PASS");candidate+=Number(y.status==="PASS");
   if(x.status==="PASS"&&y.status!=="PASS")regressions.push({pass,id});
   healthy&&=![x,y].some(r=>["MODEL_REJECTED","REVIEW_BLOCKED","SANDBOX_FAILED"].includes(r.status));
  }
 }
 const decision=healthy&&withinMemory&&regressions.length===0&&candidate===9&&candidate>baseline?"REQUEST_INDEPENDENT_REVIEW":"RETAIN_BASELINE";
 return freeze({candidateSha:currentContext.candidateSha,registrySha:currentContext.registrySha,baseline,candidate,total:9,regressions,healthy,withinMemory,decision,authority:false,verified:false,automaticPromotion:false,releaseAllowed:false});
}
