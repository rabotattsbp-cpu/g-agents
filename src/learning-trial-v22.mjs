import {randomInt} from "node:crypto";
import {provePolynomial} from "./polynomial-proof.mjs";
import {parseReviewCase} from "./code-review.mjs";
import {learningTasks} from "./learning-v2.mjs";
import {diagnoseProposal} from "./learning-diagnostics.mjs";
import {repairFeedback} from "./learning-feedback.mjs";
const tasks=Object.freeze([
 {id:"repair-scaled-sum-square",seed:"2*a*a+b*b",requirement:"Add a and b, square the sum, then double the result.",reference:"2*(a+b)*(a+b)",expected:(a,b)=>2*(a+b)*(a+b)},
 {id:"repair-shifted-product",seed:"a*b-6",requirement:"Add two to a, subtract three from b, and multiply the two results.",reference:"(a+2)*(b-3)",expected:(a,b)=>(a+2)*(b-3)},
 {id:"repair-linear-offset",seed:"2*a+4*b-9",requirement:"Subtract four times b from twice a, then add nine.",reference:"2*a-4*b+9",expected:(a,b)=>2*a-4*b+9}
].map(Object.freeze));
const freshTasks=Object.freeze([
 {id:"fresh-scaled-difference",seed:"3*a*a-b*b",requirement:"Subtract a from b, square the difference, then triple the result.",reference:"3*(b-a)*(b-a)",expected:(a,b)=>3*(b-a)*(b-a)},
 {id:"fresh-offset-product",seed:"a*b+4",requirement:"Subtract four from a, add one to b, then multiply the results.",reference:"(a-4)*(b+1)",expected:(a,b)=>(a-4)*(b+1)},
 {id:"fresh-weighted-linear",seed:"a+3*b-8",requirement:"Add five times a to the negative of three times b, then subtract eight.",reference:"5*a-3*b-8",expected:(a,b)=>5*a-3*b-8}
].map(Object.freeze));
export const adaptiveFreshTasks=Object.freeze(freshTasks.map(x=>x.id));
const fixed=Object.freeze([[2,3],[-4,7],[0,0],[8,-13],[1234,5678],[-9,-12],[1000000,-1000000],[1,0],[0,1],[9,9],[-1000,3],[7,-2],[-1000000,1000000]].map(Object.freeze));
const need=(v,m)=>{if(!v)throw Error(m)};
export async function runLearningTrialV22({runner,sandbox,model,suite="regression",onResult=()=>{},onDiagnostic=()=>{}}){
 need(["qwen2.5-coder:1.5b","qwen3:4b-instruct"].includes(model)&&runner&&typeof runner.status==="function"&&typeof runner.proposeExpression==="function"&&typeof runner.proposeReview==="function"&&sandbox&&typeof sandbox.run==="function"&&typeof onResult==="function"&&typeof onDiagnostic==="function"&&["regression","fresh"].includes(suite),"invalid learning adapters");
 let calls=0;
 function check(){const s=runner.status();need(s?.attempted===calls&&s.remaining===9-calls&&!s.active&&!s.stopped&&s.maxRequestedGeneratedTokens===2304,"learning budget invalid")}
 check();
 async function ask(fn){check();calls++;let value=null;try{value=await fn()}catch{}check();return value}
 async function execute(source,task,pairs){
  check();
  const code="const pairs="+JSON.stringify(pairs)+";const f=(a,b)=>("+source+");console.log(JSON.stringify(pairs.map(([a,b])=>f(a,b))));";
  const r=await sandbox.run(code,{timeoutMs:10000,outputBytes:1024});check();
  need(r&&typeof r.ok==="boolean"&&typeof r.stdout==="string"&&typeof r.stderr==="string","invalid sandbox response");
  let values;try{values=JSON.parse(r.stdout)}catch{}
  const clean=r.ok===true&&r.exitCode===0&&r.reason===null&&r.stderr.trim()===""&&Array.isArray(values)&&values.length===pairs.length&&values.every(Number.isSafeInteger);
  return {matched:clean?pairs.filter(([a,b],i)=>values[i]===task.expected(a,b)).length:0,clean};
 }
 const rows=[];
 for(const task of suite==="fresh"?freshTasks:tasks){
  need((suite==="fresh"?adaptiveFreshTasks:learningTasks).includes(task.id)&&!provePolynomial(task.seed,task.reference).equivalent,"invalid learning fixture");
  const prompt="Repair the previous expression "+task.seed+". Requirement: "+task.requirement+" Return only the corrected expression.";
  let p=await ask(()=>runner.proposeExpression(prompt));
  let diagnostic=diagnoseProposal(p,model,task.reference),retried=false;
  const firstStatus=diagnostic.status,firstReason=diagnostic.reason;
  onDiagnostic(Object.freeze({id:task.id,attempt:1,reason:diagnostic.reason,hash:diagnostic.hash}));
  const feedback=repairFeedback(diagnostic);
  if(feedback!==null){
   retried=true;
   // No reference, hidden operands or raw prior model output in feedback.
   p=await ask(()=>runner.proposeExpression(prompt+" "+feedback));
   diagnostic=diagnoseProposal(p,model,task.reference);
   onDiagnostic(Object.freeze({id:task.id,attempt:2,reason:diagnostic.reason,hash:diagnostic.hash}));
  }
  const review=await ask(()=>runner.proposeReview("Choose two signed integers to challenge this arithmetic requirement: "+task.requirement+" Return two integers separated by a comma. No verdict."));
  let extra=null,proof=null,status="MODEL_REJECTED",baseMatched=0,reviewMatched=0;
  try{need(review?.model===model&&review.role==="Inspector"&&review.kind==="untrusted-review-case","invalid review");extra=parseReviewCase(review.summary)}catch{}
  proof=diagnostic.proof;status=diagnostic.status;
  if(proof?.equivalent){
   const pairs=[...fixed,...Array.from({length:16},()=>[randomInt(-1000000,1000001),randomInt(-1000000,1000001)])];
   need(pairs.length===28,"invalid base scenario count");
   const base=await execute(proof.canonical,task,pairs);baseMatched=base.matched;
   let additional={matched:0,clean:false};
   if(extra){const [a,b]=extra;additional=await execute(proof.canonical,task,[[a,b],[b,a],[a,0],[0,b]]);reviewMatched=additional.matched}
   status=base.clean&&baseMatched===28&&additional.clean&&reviewMatched===4?"PASS":!extra?"REVIEW_BLOCKED":"SANDBOX_FAILED";
  }
  const row=Object.freeze({id:task.id,status,formal:proof?.equivalent===true,baseMatched,reviewMatched,firstStatus,firstReason,retried});rows.push(row);onResult(row);
 }
 check();need(calls===6+rows.filter(r=>r.retried).length&&calls<=9,"incomplete learning trial");
 return Object.freeze({rows:Object.freeze(rows),requests:calls,authority:false});
}
