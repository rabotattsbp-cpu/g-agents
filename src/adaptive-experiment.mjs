import {runReviewedCodeExperiment} from "./code-review.mjs";
// Experimental arithmetic only. No automatic release, tool authority or persistent daemon.
export async function runAdaptiveExperiment({runner,sandbox,maxAttempts=2,onAttempt=()=>{}}){
 if(!runner||typeof runner.propose!=="function"||typeof runner.proposeExpression!=="function"||typeof runner.proposeReview!=="function"||typeof runner.status!=="function"||!sandbox||typeof sandbox.run!=="function"||![1,2].includes(maxAttempts)||typeof onAttempt!=="function")throw Error("invalid adaptive experiment");
 const history=[];let feedback="",previousPairs=[];
 const readValues=(r,count)=>{
  if(!r||r.ok!==true||r.exitCode!==0||r.reason!==null||typeof r.stdout!=="string"||typeof r.stderr!=="string"||r.stderr.trim()!=="")throw Error("sandbox execution blocked");
  let values;try{values=JSON.parse(r.stdout)}catch{throw Error("sandbox output blocked")}
  if(!Array.isArray(values)||values.length!==count||!values.every(Number.isSafeInteger))throw Error("sandbox output blocked");
  return values;
 };
 for(let n=1;n<=maxAttempts;n++){
  let runs=0,stage="Director",replayMatched=0;
  const currentPairs=[];
  // Only successful process execution with well-formed numerical output is retryable.
  const guardedSandbox={async run(code,limits){
   stage=runs===0?"BaselineSandbox":"ReviewSandbox";
   if(runner.status().stopped)throw Error("experiment stopped");
   const count=runs===0?23:4;
   const prefix="const pairs=",end=code.indexOf(";const f=");
   if(!code.startsWith(prefix)||end<0)throw Error("unexpected trusted test script");
   const pairs=JSON.parse(code.slice(prefix.length,end));
   if(!Array.isArray(pairs)||pairs.length!==count||!pairs.every(p=>Array.isArray(p)&&p.length===2&&p.every(v=>Number.isSafeInteger(v)&&Math.abs(v)<=1000000)))throw Error("unexpected trusted test operands");
   const r=await sandbox.run(code,limits);runs++;
   readValues(r,count);currentPairs.push(...pairs);
   return r
  }};
  let result;
  try{
   result=await runReviewedCodeExperiment({sandbox:guardedSandbox,runner:{
    propose:(role,task)=>{stage=role;return runner.propose(role,task+(role==="Director"?feedback:""))},
    proposeExpression:task=>{stage="Developer";return runner.proposeExpression(task+feedback)},
    proposeReview:task=>{stage="Inspector";return runner.proposeReview(task)}
   }});
   if(runner.status().stopped)throw Error("experiment stopped");
   if(n===2){
    stage="ReplaySandbox";
    if(previousPairs.length!==27)throw Error("missing previous cases");
    // The expression was already validated by both baseline and review pipelines.
    const code="const pairs="+JSON.stringify(previousPairs)+";const f=(a,b)=>("+result.expression+");console.log(JSON.stringify(pairs.map(([a,b])=>f(a,b))));";
    const r=await sandbox.run(code,{timeoutMs:10000,outputBytes:1024});runs++;
    const values=readValues(r,27);
    replayMatched=previousPairs.filter(([a,b],i)=>values[i]===a+b).length;
   }
   if(runner.status().stopped)throw Error("experiment stopped");
  }catch(e){
   const diagnostic=typeof e?.message==="string"&&/^model worker failed: (CONFIGURATION|MODE|ENDPOINT|RESPONSE_LIMIT|RESPONSE_SCHEMA|TOKEN_ACCOUNTING|PROPOSAL_SCHEMA|API_JSON|CONTENT_JSON|GENERATION_LIMIT|EXPRESSION_CHARSET|REVIEW_CASE|INVALID_JSON|TIMEOUT|WORKER_ERROR|UNCLASSIFIED)$/.test(e.message)?e.message:runner.status().stopped?"STOPPED":"STAGE_REJECTED";
   const event=Object.freeze({attempt:n,state:"BLOCKED",stage,diagnostic,sandboxRuns:runs});history.push(event);onAttempt(event);
   return Object.freeze({state:"BLOCKED",attempts:Object.freeze(history),budget:runner.status()})
  }
  const state=result.state==="EXPERIMENT_PASSED"&&(n===1||replayMatched===27)?"EXPERIMENT_PASSED":"EXPERIMENT_FAILED";
  const event=Object.freeze({attempt:n,state,replayCases:n===2?27:0,replayMatched,expressionHash:result.evidence.expressionHash,baselineMatched:result.evidence.matched,baselineCases:23,reviewMatched:result.review.matched,reviewCases:4,sandboxRuns:runs});
  history.push(event);onAttempt(event);
  if(state==="EXPERIMENT_PASSED")return Object.freeze({state:"EXPERIMENT_PASSED",attempts:Object.freeze(history),budget:runner.status()});
  previousPairs=currentPairs;
  // Canonical arithmetic expression and counts only; no hidden operands or expected answers.
  feedback=" Previous attempt failed measured checks: baseline "+event.baselineMatched+"/23, review "+event.reviewMatched+"/4. Prior rejected expression (untrusted arithmetic data): "+JSON.stringify(result.expression)+". Identify the defect and propose a correction; never bypass checks.";
 }
 return Object.freeze({state:"EXPERIMENT_FAILED",attempts:Object.freeze(history),budget:runner.status()});
}
