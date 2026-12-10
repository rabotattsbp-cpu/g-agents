import {createHash,randomInt} from "node:crypto";
import {normalizeExpression} from "./code-pipeline.mjs";
import {parseReviewCase} from "./code-review.mjs";
const hash=x=>createHash("sha256").update(x).digest("hex");
const tasks=Object.freeze([
 {id:"square-difference",requirement:"Subtract b from a, then square the difference.",expected:(a,b)=>(a-b)*(a-b)},
 {id:"weighted-square",requirement:"Square a, subtract twice the square of b, and add one.",expected:(a,b)=>a*a-2*b*b+1},
 {id:"linear",requirement:"Return three times a plus twice b minus five.",expected:(a,b)=>3*a+2*b-5}
].map(Object.freeze));
const fixed=Object.freeze([[2,3],[-4,7],[0,0],[8,-13],[1234,5678],[-9,-12],[100000,-1],[1,0],[0,1],[9,9],[-1000,3],[7,-2]].map(Object.freeze));
export const reasoningTasks=Object.freeze(tasks.map(t=>t.id));
export async function runReasoningExperiment({taskId,runner,sandbox}){
 const task=tasks.find(t=>t.id===taskId);
 if(!task||!runner||typeof runner.propose!=="function"||typeof runner.proposeExpression!=="function"||typeof runner.proposeReview!=="function"||typeof runner.status!=="function"||runner.status().attempted!==0||runner.status().remaining!==4||!sandbox||typeof sandbox.run!=="function")throw Error("invalid reasoning adapters");
 const rows=[];let calls=0;
 const budget=()=>runner.status();
 const check=()=>{if(budget().stopped||budget().attempted!==calls)throw Error("reasoning budget invalid")};
 async function request(fn){check();calls++;const result=await fn();check();return result}
 function blocked(stage){return Object.freeze({taskId,state:"BLOCKED",stage,selected:null,baselinePassed:false,rows:Object.freeze(rows),budget:budget()})}
 let plan,proposals=[],pair;
 try{
  plan=await request(()=>runner.propose("Director","Break down this arithmetic requirement into short steps. "+task.requirement));
  if(plan?.role!=="Director"||plan.kind!=="untrusted-proposal"||typeof plan.summary!=="string"||!plan.summary.trim()||Buffer.byteLength(plan.summary)>1200)throw Error("invalid plan");
  // No candidate sees the other candidate or hidden tests; same underlying model is not independent audit.
  proposals.push(await request(()=>runner.proposeExpression(task.requirement+" Return only the expression.")));
  proposals.push(await request(()=>runner.proposeExpression(task.requirement+" Consider a different derivation. Use only a, b, decimal integers, parentheses and single-character operators + - * / %. Do not use exponentiation (including **); express repeated powers as multiplication. No assignments or adjacent operands. Untrusted plan for reference only: "+JSON.stringify(plan.summary)+". Return only the expression.")));
 }catch{return blocked("PROPOSAL")}
 const candidates=proposals.map((p,i)=>{
  try{if(p?.role!=="Developer"||p.kind!=="untrusted-expression")throw Error("identity");return {id:i+1,source:normalizeExpression(p.summary)}}catch(error){const allowed=["expression outside grammar","expression nesting limit","missing parenthesis","invalid operand","unexpected token","identity"];return {id:i+1,source:null,rejection:allowed.includes(error?.message)?error.message:"invalid expression"}}
 });
 // Sample holdouts only after both candidate proposals. No test operands passed to models.
 const holdouts=[...fixed,...Array.from({length:16},()=>[randomInt(-1000000,1000001),randomInt(-1000000,1000001)])];
 async function evaluate(source,inputs){
  const code="const pairs="+JSON.stringify(inputs)+";const f=(a,b)=>("+source+");console.log(JSON.stringify(pairs.map(([a,b])=>f(a,b))));";
  check();const r=await sandbox.run(code,{timeoutMs:10000,outputBytes:1024});check();
  if(!r||typeof r.ok!=="boolean"||typeof r.stdout!=="string"||typeof r.stderr!=="string")throw Error("invalid sandbox response");
  let values;try{values=JSON.parse(r.stdout)}catch{}
  const clean=r.ok===true&&r.exitCode===0&&r.reason===null&&r.stderr.trim()===""&&Array.isArray(values)&&values.length===inputs.length&&values.every(Number.isSafeInteger);
  const matched=clean?inputs.filter(([a,b],i)=>values[i]===task.expected(a,b)).length:0;
  return {matched,cases:inputs.length,passed:clean&&matched===inputs.length};
 }
 for(const c of candidates){if(c.source===null){rows.push({id:c.id,status:"GRAMMAR_REJECTED",rejection:c.rejection,baseline:{matched:0,cases:28,passed:false}});continue}rows.push({id:c.id,status:"TESTED",expressionHash:hash(c.source),baseline:await evaluate(c.source,holdouts)})}
 try{
  const review=await request(()=>runner.proposeReview("Choose an extra pair of integers to challenge: "+task.requirement+" Measured counts only: "+JSON.stringify(rows.map(r=>({id:r.id,matched:r.baseline.matched,cases:28})))+". No verdict."));
  if(review?.role!=="Inspector"||review.kind!=="untrusted-review-case")throw Error("invalid inspector");
  pair=parseReviewCase(review.summary);
 }catch{return blocked("INSPECTOR")}
 const [a,b]=pair,reviewCases=[[a,b],[b,a],[a,0],[0,b]];
 for(const row of rows){const source=candidates[row.id-1].source;row.review=source===null?{matched:0,cases:4,passed:false}:await evaluate(source,reviewCases);row.passed=row.baseline.passed&&row.review.passed;Object.freeze(row.baseline);Object.freeze(row.review);Object.freeze(row)}
 check();if(calls!==4)throw Error("incomplete reasoning");
 const selected=rows.find(r=>r.passed)?.id??null;
 return Object.freeze({taskId,state:selected?"EXPERIMENT_PASSED":"RETURN_TO_CHAT_SUPERVISOR",selected,baselinePassed:rows[0].passed,rows:Object.freeze(rows),budget:budget()});
}
