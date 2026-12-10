import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";
import {normalizeExpression} from "./code-pipeline.mjs";
const hash=s=>createHash("sha256").update(s).digest("hex");
const cases=Object.freeze([[2,3],[-4,7],[0,0],[8,-13],[1234,5678],[-9,-12],[100000,-1],[1,0],[0,1],[9,9],[-1000,3],[7,-2]].map(Object.freeze));
const tasks=Object.freeze([
 {id:"add",prompt:"Return the sum of integer variables a and b.",expected:(a,b)=>a+b},
 {id:"subtract",prompt:"Return the difference obtained by subtracting b from a.",expected:(a,b)=>a-b},
 {id:"multiply",prompt:"Return the product of a and b.",expected:(a,b)=>a*b},
 {id:"affine",prompt:"Double a, then subtract b, then add seven.",expected:(a,b)=>2*a-b+7},
 {id:"square-sum",prompt:"Square each variable separately, then add the two squares.",expected:(a,b)=>a*a+b*b},
 {id:"square-difference",prompt:"Subtract b from a, then square the resulting difference.",expected:(a,b)=>(a-b)*(a-b)}
].map(Object.freeze));
export const benchmarkTaskIds=Object.freeze(tasks.map(t=>t.id));
export async function runModelBenchmark({runner,sandbox,onResult=()=>{}}){
 if(!runner||typeof runner.proposeExpression!=="function"||typeof runner.status!=="function"||!sandbox||typeof sandbox.run!=="function")throw Error("missing benchmark adapters");
 const rows=[];
 for(const t of tasks){
  const start=performance.now();let p,expression,row;
  try{p=await runner.proposeExpression(t.prompt+" Use only arithmetic expression syntax.")}
  catch(e){row={id:t.id,status:"MODEL_REJECTED",matched:0,cases:cases.length,elapsedMs:Math.round(performance.now()-start),diagnostic:typeof e?.message==="string"&&/^model worker failed: [A-Z_]+$/.test(e.message)?e.message:"request failed"}}
  if(!row){
   try{if(p?.role!=="Developer"||p.kind!=="untrusted-expression")throw Error("invalid proposal");expression=normalizeExpression(p.summary)}
   catch{row={id:t.id,status:"GRAMMAR_REJECTED",matched:0,cases:cases.length,elapsedMs:Math.round(performance.now()-start)}}
  }
  if(!row){
   const code="const pairs="+JSON.stringify(cases)+";const f=(a,b)=>("+expression+");console.log(JSON.stringify(pairs.map(([a,b])=>f(a,b))));";
   const result=await sandbox.run(code,{timeoutMs:10000,outputBytes:1024});
   if(!result||typeof result.ok!=="boolean"||typeof result.stdout!=="string"||typeof result.stderr!=="string")throw Error("invalid sandbox response");
   let actual;try{actual=JSON.parse(result.stdout)}catch{}
   const valid=Array.isArray(actual)&&actual.length===cases.length&&actual.every(Number.isSafeInteger);
   const matched=valid?cases.filter(([a,b],i)=>actual[i]===t.expected(a,b)).length:0;
   const passed=result.ok===true&&result.exitCode===0&&result.reason===null&&result.stderr.trim()===""&&valid&&matched===cases.length;
   row={id:t.id,status:passed?"PASS":"INCORRECT",matched,cases:cases.length,elapsedMs:Math.round(performance.now()-start),expressionHash:hash(expression),codeHash:hash(code)};
  }
  const frozen=Object.freeze(row);rows.push(frozen);onResult(frozen);
 }
 return Object.freeze({rows:Object.freeze(rows),solved:rows.filter(r=>r.status==="PASS").length,total:tasks.length,matched:rows.reduce((n,r)=>n+r.matched,0),cases:tasks.length*cases.length,budget:runner.status()});
}
