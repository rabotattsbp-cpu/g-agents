import {createHash,randomInt} from "node:crypto";
import {provePolynomial} from "./polynomial-proof.mjs";
import {parseReviewCase} from "./code-review.mjs";
const hash=s=>createHash("sha256").update(s).digest("hex");
const tasks=Object.freeze([
 {id:"repair-weighted-difference-square",seed:"4*a*a-b*b",requirement:"Double a, subtract b, then square the result.",reference:"(2*a-b)*(2*a-b)",expected:(a,b)=>(2*a-b)*(2*a-b)},
 {id:"repair-sum-difference-product",seed:"a*a+b*b+7",requirement:"Multiply the sum of a and b by the difference a minus b, then add seven.",reference:"(a+b)*(a-b)+7",expected:(a,b)=>(a+b)*(a-b)+7},
 {id:"repair-weighted-sums",seed:"5*a+5*b",requirement:"Add three times the difference a minus b to twice the sum of a and b.",reference:"3*(a-b)+2*(a+b)",expected:(a,b)=>3*(a-b)+2*(a+b)}
].map(Object.freeze));
const fixed=Object.freeze([[2,3],[-4,7],[0,0],[8,-13],[1234,5678],[-9,-12],[1000000,-1000000],[1,0],[0,1],[9,9],[-1000,3],[7,-2]].map(Object.freeze));
export const reasoningV2Tasks=Object.freeze(tasks.map(t=>t.id));
const need=(v,m)=>{if(!v)throw Error(m)};
// Trusted host adapters; model outputs are proposals, never evidence or authority.
export async function runReasoningV2({runner,sandbox,model,pass,onResult=()=>{}}){
 need(["qwen2.5-coder:1.5b","qwen3:4b-instruct"].includes(model)&&[1,2,3].includes(pass)&&runner&&typeof runner.status==="function"&&typeof runner.proposeExpression==="function"&&typeof runner.proposeReview==="function"&&sandbox&&typeof sandbox.run==="function"&&typeof onResult==="function","invalid reasoning adapters");
 let calls=0;
 function check(){
  const s=runner.status();
  need(s&&s.attempted===calls&&s.remaining===9-calls&&!s.active&&!s.stopped&&s.maxRequestedGeneratedTokens===2304,"reasoning budget invalid");
 }
 check();
 async function ask(fn){
  check();calls++;let value=null;try{value=await fn()}catch{}check();return value;
 }
 const rows=[];
 async function execute(source,task,pairs){
  check();
  const code="const pairs="+JSON.stringify(pairs)+";const f=(a,b)=>("+source+");console.log(JSON.stringify(pairs.map(([a,b])=>f(a,b))));";
  const r=await sandbox.run(code,{timeoutMs:10000,outputBytes:1024});check();
  need(r&&typeof r.ok==="boolean"&&typeof r.stdout==="string"&&typeof r.stderr==="string","invalid sandbox response");
  let values;try{values=JSON.parse(r.stdout)}catch{}
  const clean=r.ok===true&&r.exitCode===0&&r.reason===null&&r.stderr.trim()===""&&Array.isArray(values)&&values.length===pairs.length&&values.every(Number.isSafeInteger);
  const matched=clean?pairs.filter(([a,b],i)=>values[i]===task.expected(a,b)).length:0;
  return {matched,cases:pairs.length,passed:clean&&matched===pairs.length};
 }
 for(const task of tasks){
  need(!provePolynomial(task.seed,task.reference).equivalent,"invalid wrong seed");
  const prompt="Repair the previous expression "+task.seed+". Requirement: "+task.requirement+" Return only the corrected expression.";
  const guided=prompt+" Break the requirement into operations in order before composing the expression. Check signs and operands. Use only a, b, decimal integers, parentheses and + - *. Do not use exponentiation; represent squares by multiplying the same parenthesized expression. No assignments or adjacent operands.";
  const order=pass%2===1?["direct","guided"]:["guided","direct"],proposals={};
  for(const mode of order)proposals[mode]=await ask(()=>runner.proposeExpression(mode==="direct"?prompt:guided));
  const review=await ask(()=>runner.proposeReview("Choose two signed integers to challenge this arithmetic requirement: "+task.requirement+" Return two integers separated by a comma. No verdict."));
  let extra=null;
  try{need(review?.model===model&&review.role==="Inspector"&&review.kind==="untrusted-review-case","invalid review");extra=parseReviewCase(review.summary)}catch{}
  const pairs=[...fixed,...Array.from({length:16},()=>[randomInt(-1000000,1000001),randomInt(-1000000,1000001)])];
  const outcomes={};
  for(const mode of ["direct","guided"]){
   const p=proposals[mode];let proof=null,status="MODEL_REJECTED",base={matched:0,cases:28,passed:false},additional={matched:0,cases:4,passed:false};
   if(p?.model===model&&p.role==="Developer"&&p.kind==="untrusted-expression"){
    try{proof=provePolynomial(p.summary,task.reference);status=proof.equivalent?"PROVED":"FORMAL_MISMATCH"}catch{status="PROOF_REJECTED"}
   }
   if(proof?.equivalent){
    base=await execute(proof.canonical,task,pairs);
    if(extra){const [a,b]=extra;additional=await execute(proof.canonical,task,[[a,b],[b,a],[a,0],[0,b]])}
    status=base.passed&&additional.passed?"PASS":!extra?"REVIEW_BLOCKED":"SANDBOX_FAILED";
   }
   outcomes[mode]=Object.freeze({status,formal:proof?.equivalent===true,expressionHash:proof?hash(proof.canonical):null,base:Object.freeze(base),review:Object.freeze(additional)});
  }
  const row=Object.freeze({id:task.id,direct:outcomes.direct,guided:outcomes.guided,selected:outcomes.direct.status==="PASS"?"direct":outcomes.guided.status==="PASS"?"guided":null});
  rows.push(row);onResult(row);
 }
 check();need(calls===9,"incomplete reasoning");
 const direct=rows.filter(x=>x.direct.status==="PASS").length,guided=rows.filter(x=>x.guided.status==="PASS").length,combined=rows.filter(x=>x.selected!==null).length;
 return Object.freeze({rows:Object.freeze(rows),direct,guided,combined,total:3,requests:calls,authority:false,verified:false,releaseAllowed:false});
}
