import {deriveLearningPolicy,learningTasks,LEARNING_TRAINING_SHA} from "./learning-v2.mjs";
import {adaptiveFreshTasks} from "./learning-trial-v22.mjs";
import {repairFeedback} from "./learning-feedback.mjs";
import {MODEL_MANIFESTS} from "./engine-policy-v2.mjs";
const small="qwen2.5-coder:1.5b",large="qwen3:4b-instruct";
const need=(v,m)=>{if(!v)throw Error(m)};
const exact=(x,k)=>x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(s=>Object.hasOwn(x,s));
const dense=(a,n)=>Array.isArray(a)&&a.length===n&&Array.from({length:n},(_,i)=>Object.hasOwn(a,i)).every(Boolean);
const int=(n,a,b)=>Number.isSafeInteger(n)&&n>=a&&n<=b;
const statuses=["PASS","FORMAL_MISMATCH","PROOF_REJECTED","MODEL_REJECTED","REVIEW_BLOCKED","SANDBOX_FAILED"];
// Union of previously passing cases, from PR11 run 48498974072 and PR12 run
// 48501051907. Each listed task passed in all three repetitions.
const previous=Object.freeze({
 regression:Object.freeze({[small]:Object.freeze(["repair-shifted-product"]),[large]:Object.freeze([...learningTasks])}),
 fresh:Object.freeze({[small]:Object.freeze(["fresh-scaled-difference"]),[large]:Object.freeze(["fresh-scaled-difference"])})
});
export function evaluateLearningV22({training,regression,fresh,currentContext}){
 need(exact(currentContext,["candidateSha","registrySha"]),"invalid context");
 const policy=deriveLearningPolicy({training,...currentContext});need(policy.strategy==="DIRECT_FORMAL_REPAIR","no training candidate");
 function suite(data,name,ids){
  need(dense(data,6),"missing paired observations");
  const map=new Map(),lost=[];let healthy=true,withinMemory=true;
  for(const x of data){
   need(exact(x,["candidateSha","registrySha","trainingSha","model","manifest","pass","rows","requests","elapsedMs","peakMiB","authority"])&&x.candidateSha===currentContext.candidateSha&&x.registrySha===currentContext.registrySha&&x.trainingSha===LEARNING_TRAINING_SHA&&[small,large].includes(x.model)&&x.manifest===MODEL_MANIFESTS[x.model]&&int(x.pass,1,3)&&int(x.requests,6,9)&&int(x.elapsedMs,1,1200000)&&int(x.peakMiB,1,5120)&&x.authority===false&&dense(x.rows,3),"invalid adaptive observation");
   const seen=new Set();let retries=0;
   for(const r of x.rows){
    need(exact(r,["id","status","formal","baseMatched","reviewMatched","firstStatus","firstReason","retried"])&&ids.includes(r.id)&&!seen.has(r.id)&&statuses.includes(r.status)&&typeof r.formal==="boolean"&&typeof r.retried==="boolean"&&int(r.baseMatched,0,28)&&int(r.reviewMatched,0,4),"invalid adaptive task");
    need(["PROVED","FORMAL_MISMATCH","PROOF_REJECTED","MODEL_REJECTED"].includes(r.firstStatus)&&typeof r.firstReason==="string"&&r.firstReason.length<=40,"invalid first diagnostic");
    need(r.retried===(repairFeedback({status:r.firstStatus,reason:r.firstReason})!==null),"retry policy mismatch");
    if(r.firstStatus==="PROVED")need(r.firstReason==="NONE"&&r.formal,"lost proved proposal");
    if(!r.retried&&r.firstStatus!=="PROVED")need(!r.formal&&r.status===r.firstStatus,"changed unretired proposal");
    need(r.status==="PASS"?(r.formal&&r.baseMatched===28&&r.reviewMatched===4):!(r.formal&&r.baseMatched===28&&r.reviewMatched===4),"contradictory evidence");
    if(!r.formal)need(r.baseMatched===0&&r.reviewMatched===0&&["FORMAL_MISMATCH","PROOF_REJECTED","MODEL_REJECTED"].includes(r.status),"unproved execution");
    else need(["PASS","REVIEW_BLOCKED","SANDBOX_FAILED"].includes(r.status),"invalid proved status");
    retries+=Number(r.retried);seen.add(r.id);
    if(previous[name][x.model].includes(r.id)&&r.status!=="PASS")lost.push(Object.freeze({model:x.model,pass:x.pass,id:r.id}));
    healthy&&=!["MODEL_REJECTED","REVIEW_BLOCKED","SANDBOX_FAILED"].includes(r.status);
   }
   need(x.requests===6+retries,"retry accounting");
   const key=x.model+"/"+x.pass;need(!map.has(key),"duplicate paired pass");map.set(key,x);
   withinMemory&&=x.peakMiB<=4096;
  }
  let baseline=0,candidate=0;const regressions=[];
  for(let pass=1;pass<=3;pass++){
   const a=map.get(small+"/"+pass),b=map.get(large+"/"+pass);need(a&&b,"missing paired pass");
   for(const id of ids){
    const x=a.rows.find(r=>r.id===id),y=b.rows.find(r=>r.id===id);
    baseline+=Number(x.status==="PASS");candidate+=Number(y.status==="PASS");
    if(x.status==="PASS"&&y.status!=="PASS")regressions.push(Object.freeze({pass,id}));
   }
  }
  return Object.freeze({baseline,candidate,total:9,lost:Object.freeze(lost),regressions:Object.freeze(regressions),healthy,withinMemory,decision:healthy&&withinMemory&&lost.length===0&&regressions.length===0&&candidate===9&&candidate>baseline?"REQUEST_INDEPENDENT_REVIEW":"RETAIN_BASELINE"});
 }
 const a=suite(regression,"regression",learningTasks),b=suite(fresh,"fresh",adaptiveFreshTasks);
 return Object.freeze({regression:a,fresh:b,decision:a.decision==="REQUEST_INDEPENDENT_REVIEW"&&b.decision==="REQUEST_INDEPENDENT_REVIEW"?"REQUEST_INDEPENDENT_REVIEW":"RETAIN_BASELINE",authority:false,verified:false,automaticPromotion:false,releaseAllowed:false});
}
