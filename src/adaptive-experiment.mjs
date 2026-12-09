import {runReviewedCodeExperiment} from "./code-review.mjs";
// Experimental arithmetic only. No automatic release, tool authority or persistent daemon.
export async function runAdaptiveExperiment({runner,sandbox,maxAttempts=2,onAttempt=()=>{}}){
 if(!runner||typeof runner.propose!=="function"||typeof runner.proposeExpression!=="function"||typeof runner.proposeReview!=="function"||typeof runner.status!=="function"||!sandbox||typeof sandbox.run!=="function"||![1,2].includes(maxAttempts)||typeof onAttempt!=="function")throw Error("invalid adaptive experiment");
 const history=[];let feedback="";
 for(let n=1;n<=maxAttempts;n++){
  let runs=0;
  // Only successful process execution with well-formed numerical output is retryable.
  const guardedSandbox={async run(code,limits){
   if(runner.status().stopped)throw Error("experiment stopped");
   const r=await sandbox.run(code,limits);runs++;
   if(!r||r.ok!==true||r.exitCode!==0||r.reason!==null||typeof r.stdout!=="string"||typeof r.stderr!=="string"||r.stderr.trim()!=="")throw Error("sandbox execution blocked");
   let values;try{values=JSON.parse(r.stdout)}catch{throw Error("sandbox output blocked")}
   if(!Array.isArray(values)||values.length!==(runs===1?23:4)||!values.every(Number.isSafeInteger))throw Error("sandbox output blocked");
   return r
  }};
  let result;
  try{
   result=await runReviewedCodeExperiment({sandbox:guardedSandbox,runner:{
    propose:(role,task)=>runner.propose(role,task+(role==="Director"?feedback:"")),
    proposeExpression:task=>runner.proposeExpression(task+feedback),
    proposeReview:task=>runner.proposeReview(task)
   }});
   if(runner.status().stopped)throw Error("experiment stopped");
  }catch{
   const event=Object.freeze({attempt:n,state:"BLOCKED",sandboxRuns:runs});history.push(event);onAttempt(event);
   return Object.freeze({state:"BLOCKED",attempts:Object.freeze(history),budget:runner.status()})
  }
  const event=Object.freeze({attempt:n,state:result.state,expressionHash:result.evidence.expressionHash,baselineMatched:result.evidence.matched,baselineCases:23,reviewMatched:result.review.matched,reviewCases:4,sandboxRuns:runs});
  history.push(event);onAttempt(event);
  if(result.state==="EXPERIMENT_PASSED")return Object.freeze({state:"EXPERIMENT_PASSED",attempts:Object.freeze(history),budget:runner.status()});
  // Counts only, no hidden operands, expected answers or raw model output.
  feedback=" Previous attempt failed measured checks: baseline "+event.baselineMatched+"/23, review "+event.reviewMatched+"/4. Reconsider the requirement; never bypass checks.";
 }
 return Object.freeze({state:"EXPERIMENT_FAILED",attempts:Object.freeze(history),budget:runner.status()});
}
