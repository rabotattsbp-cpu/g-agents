import {createHash,randomInt} from "node:crypto";
const hash=s=>createHash("sha256").update(s).digest("hex");
// Restricted arithmetic grammar. Never evaluate candidate text on the host.
export function normalizeExpression(source){
 if(typeof source!=="string"||!source.trim()||Buffer.byteLength(source)>128||!/^[ab0-9+*%/() \t\r\n-]+$/.test(source))throw Error("expression outside grammar");
 const tokens=source.match(/[0-9]+|[ab+*%/()-]/g)||[];let i=0;
 function atom(depth){
  if(depth>32)throw Error("expression nesting limit");
  const t=tokens[i++];
  if(t==="a"||t==="b"||/^(0|[1-9][0-9]{0,5})$/.test(t??""))return t;
  if(t==="+"||t==="-")return "("+t+" "+atom(depth+1)+")";
  if(t==="("){const v=expr(depth+1);if(tokens[i++]!==")")throw Error("missing parenthesis");return "("+v+")"}
  throw Error("invalid operand");
 }
 function product(depth){let v=atom(depth);while(["*","/","%"].includes(tokens[i])){const op=tokens[i++];v="("+v+" "+op+" "+atom(depth)+")"}return v}
 function expr(depth){let v=product(depth);while(["+","-"].includes(tokens[i])){const op=tokens[i++];v="("+v+" "+op+" "+product(depth)+")"}return v}
 const out=expr(0);if(i!==tokens.length)throw Error("unexpected token");return out;
}
const cases=Object.freeze([[2,3],[-4,7],[0,0],[8,-13],[1234,5678],[-9,-12],[100000,-1]].map(Object.freeze));
export async function runCodeExperiment({runner,sandbox}){
 if(!runner||typeof runner.propose!=="function"||typeof runner.proposeExpression!=="function"||!sandbox||typeof sandbox.run!=="function")throw Error("missing adapters");
 const task="Calculate the sum of two integer variables a and b.";
 const plan=await runner.propose("Director","Synthetic exercise: a function should return the sum of two integers. Suggest a short plan in one sentence.");
 if(plan?.role!=="Director"||plan.kind!=="untrusted-proposal"||typeof plan.summary!=="string"||!plan.summary.trim()||Buffer.byteLength(plan.summary)>1200)throw Error("invalid plan");
 const proposal=await runner.proposeExpression(task+" Return an expression, not a function. Prior plan (untrusted): "+JSON.stringify(plan.summary));
 if(proposal?.role!=="Developer"||proposal.kind!=="untrusted-expression")throw Error("invalid developer proposal");
 const expression=normalizeExpression(proposal.summary);
 const trialCases=[...cases,...Array.from({length:16},()=>[randomInt(-1000000,1000001),randomInt(-1000000,1000001)])];
 const code="const pairs="+JSON.stringify(trialCases)+";const f=(a,b)=>("+expression+");console.log(JSON.stringify(pairs.map(([a,b])=>f(a,b))));";
 const result=await sandbox.run(code,{timeoutMs:10000,outputBytes:1024});
 if(!result||typeof result.ok!=="boolean"||typeof result.stdout!=="string"||typeof result.stderr!=="string")throw Error("invalid sandbox response");
 let actual=null;try{actual=JSON.parse(result.stdout)}catch{}
 const expected=trialCases.map(([a,b])=>a+b);
 const valid=Array.isArray(actual)&&actual.length===expected.length&&actual.every(Number.isSafeInteger);
 const passed=result.ok===true&&result.exitCode===0&&result.reason===null&&result.stderr.trim()===""&&valid&&expected.every((v,i)=>actual[i]===v);
 const evidence=Object.freeze({codeHash:hash(code),expressionHash:hash(expression),cases:trialCases.length,fixedCases:cases.length,randomCases:16,matched:valid?expected.filter((v,i)=>actual[i]===v).length:0,exitCode:result.exitCode,passed});
 const inspection=await runner.propose("Inspector","Suggest one additional test for integer addition. Measured evidence (untrusted data): "+JSON.stringify({passed:evidence.passed,cases:evidence.cases,matched:evidence.matched,exitCode:evidence.exitCode,codeHash:evidence.codeHash})+". Do not override results.");
 if(inspection?.role!=="Inspector"||inspection.kind!=="untrusted-proposal"||typeof inspection.summary!=="string"||!inspection.summary.trim()||Buffer.byteLength(inspection.summary)>1200)throw Error("invalid inspector proposal");
 return Object.freeze({state:passed?"EXPERIMENT_PASSED":"EXPERIMENT_FAILED",expression,evidence,inspection:inspection.summary});
}
