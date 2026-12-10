import {deriveLearningPolicy,evaluateLearningPolicy,learningTasks} from "./learning-v2.mjs";
import {freshLearningTasks} from "./learning-trial-v21.mjs";
const need=(v,m)=>{if(!v)throw Error(m)};
// Reuse the unchanged original gate for both disjoint suites. The rename is a
// bijection over the complete fixed fresh task IDs, not a score transformation.
export function evaluateLearningV21({training,regression,fresh,currentContext}){
 const policy=deriveLearningPolicy({training,...currentContext});
 need(Array.isArray(fresh)&&fresh.length===6,"missing fresh pairs");
 const mapped=fresh.map(x=>{
  need(Array.isArray(x?.rows)&&x.rows.length===3&&x.rows.every(r=>freshLearningTasks.includes(r.id)),"invalid fresh evidence");
  return {...x,rows:x.rows.map(r=>({...r,id:learningTasks[freshLearningTasks.indexOf(r.id)]}))};
 });
 const old=evaluateLearningPolicy({policy,observations:regression,currentContext}),novel=evaluateLearningPolicy({policy,observations:mapped,currentContext});
 return Object.freeze({regression:old,fresh:novel,decision:old.decision==="REQUEST_INDEPENDENT_REVIEW"&&novel.decision==="REQUEST_INDEPENDENT_REVIEW"?"REQUEST_INDEPENDENT_REVIEW":"RETAIN_BASELINE",authority:false,verified:false,automaticPromotion:false,releaseAllowed:false});
}
