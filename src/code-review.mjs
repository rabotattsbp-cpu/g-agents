import {createHash} from "node:crypto";
import {normalizeExpression,runCodeExperiment} from "./code-pipeline.mjs";
const hash=x=>createHash("sha256").update(x).digest("hex");
export function parseReviewCase(text){
 if(typeof text!=="string"||text.length>15||text.trim()!==text||! /^-?[0-9]{1,6},-?[0-9]{1,6}$/.test(text))throw Error("invalid inspector case");
 const pair=text.split(",").map(Number);
 if(pair.length!==2||!pair.every(n=>Number.isSafeInteger(n)&&Math.abs(n)<=999999))throw Error("invalid inspector operands");
 return Object.freeze(pair);
}
// Preserve the complete original 23-case experiment. The additional review cannot replace it.
export async function runReviewedCodeExperiment({runner,sandbox}){
 if(!runner||typeof runner.proposeReview!=="function"||typeof runner.propose!=="function"||typeof runner.proposeExpression!=="function"||!sandbox||typeof sandbox.run!=="function")throw Error("missing review adapters");
 let pair;
 const base=await runCodeExperiment({sandbox,runner:{
  propose(role,task){if(role!=="Inspector")return runner.propose(role,task);
   return (async()=>{
    const review=await runner.proposeReview("Choose two integers for an additional test of addition. Include a negative or boundary value if useful. "+task);
    if(review?.role!=="Inspector"||review.kind!=="untrusted-review-case")throw Error("invalid review identity");
    pair=parseReviewCase(review.summary);
    return {role:"Inspector",kind:"untrusted-proposal",summary:pair.join(",")};
   })();
  },proposeExpression:task=>runner.proposeExpression(task)
 }});
 if(!pair)throw Error("missing inspector case");
 // Revalidate the canonical expression and run fresh, separately from baseline.
 const expression=normalizeExpression(base.expression);
 const [a,b]=pair,cases=[[a,b],[b,a],[a,0],[0,b]];
 const code="const pairs="+JSON.stringify(cases)+";const f=(a,b)=>("+expression+");console.log(JSON.stringify(pairs.map(([a,b])=>f(a,b))));";
 const result=await sandbox.run(code,{timeoutMs:10000,outputBytes:1024});
 if(!result||typeof result.ok!=="boolean"||typeof result.stdout!=="string"||typeof result.stderr!=="string")throw Error("invalid review sandbox response");
 let actual;try{actual=JSON.parse(result.stdout)}catch{}
 const expected=cases.map(([x,y])=>x+y);
 const valid=Array.isArray(actual)&&actual.length===expected.length&&actual.every(Number.isSafeInteger);
 const matched=valid?expected.filter((v,i)=>actual[i]===v).length:0;
 const passed=result.ok===true&&result.exitCode===0&&result.reason===null&&result.stderr.trim()===""&&valid&&matched===expected.length;
 const review=Object.freeze({caseHash:hash(JSON.stringify(pair)),codeHash:hash(code),cases:4,matched,passed,exitCode:result.exitCode});
 return Object.freeze({...base,state:base.evidence.passed&&passed?"EXPERIMENT_PASSED":"EXPERIMENT_FAILED",review});
}
