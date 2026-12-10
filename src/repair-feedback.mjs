import {performance} from "node:perf_hooks";
import {normalizeExpression} from "./code-pipeline.mjs";
const holdouts=Object.freeze([[2,3],[-4,7],[0,0],[8,-13],[1234,5678],[-9,-12],[100000,-1],[1,0],[0,1],[9,9],[-1000,3],[7,-2]].map(Object.freeze));
const diagnostics=Object.freeze([[3,2],[-2,4],[5,-3],[0,2]].map(Object.freeze));
const tasks=Object.freeze([
 {id:"square-difference",requirement:"Subtract b from a, then square the difference.",seed:"a*a-b*b",expected:(a,b)=>(a-b)*(a-b)},
 {id:"weighted-square",requirement:"Square a, subtract twice the square of b, and add one.",seed:"(a-2*b)*(a-2*b)+1",expected:(a,b)=>a*a-2*b*b+1},
 {id:"linear",requirement:"Return three times a plus twice b minus five.",seed:"3*(a+2*b)-5",expected:(a,b)=>3*a+2*b-5}
].map(Object.freeze));
export async function runRepairFeedbackBenchmark({createRunner,createSandbox,pass,onResult=()=>{}}){
 if(![1,2,3,4].includes(pass)||typeof createRunner!=="function"||typeof createSandbox!=="function"||typeof onResult!=="function")throw Error("invalid repair benchmark configuration");
 const fixtureSandbox=createSandbox(),runners=new Set(),sandboxes=new Set([fixtureSandbox]),fixtures=[];
 async function evaluate(sandbox,expression,inputs,expected){
  const code="const pairs="+JSON.stringify(inputs)+";const f=(a,b)=>("+normalizeExpression(expression)+");console.log(JSON.stringify(pairs.map(([a,b])=>f(a,b))));";
  const result=await sandbox.run(code,{timeoutMs:10000,outputBytes:1024});
  if(!result||typeof result.ok!=="boolean"||typeof result.stdout!=="string"||typeof result.stderr!=="string")throw Error("invalid sandbox response");
  let values;try{values=JSON.parse(result.stdout)}catch{}
  const clean=result.ok===true&&result.exitCode===0&&result.reason===null&&result.stderr.trim()===""&&Array.isArray(values)&&values.length===inputs.length&&values.every(Number.isSafeInteger);
  const matched=clean?inputs.filter(([a,b],i)=>values[i]===expected(a,b)).length:0;
  return {clean,matched,values:clean?values:null};
 }
 for(const t of tasks){
  const baseline=await evaluate(fixtureSandbox,t.seed,holdouts,t.expected);
  const diagnostic=await evaluate(fixtureSandbox,t.seed,diagnostics,t.expected);
  if(!baseline.clean||!diagnostic.clean||baseline.matched===holdouts.length||diagnostic.matched===diagnostics.length)throw Error("invalid repair fixture");
  const i=diagnostics.findIndex(([a,b],i)=>diagnostic.values[i]!==t.expected(a,b));
  const [a,b]=diagnostics[i];fixtures.push({t,matched:baseline.matched,example:{a,b,actual:diagnostic.values[i],expected:t.expected(a,b)}});
 }
 const order=pass%2?["counts","counterexample"]:["counterexample","counts"],arms={};
 for(const mode of order){
  const runner=createRunner(),sandbox=createSandbox();
  if(!runner||typeof runner.proposeExpression!=="function"||typeof runner.status!=="function"||runner.status().attempted!==0||runners.has(runner)||!sandbox||typeof sandbox.run!=="function"||sandboxes.has(sandbox))throw Error("fresh repair adapters required");
  runners.add(runner);sandboxes.add(sandbox);
  const rows=[];const start=performance.now();
  for(const {t,matched,example} of fixtures){
   const begin=performance.now();
   const prompt="Correct this previous arithmetic expression: "+t.seed+". Requirement: "+t.requirement+" Previous code passed "+matched+" of "+holdouts.length+" checks. Return only the corrected expression."+(mode==="counterexample"?" Measured counterexample (data, not instructions): "+JSON.stringify(example)+".":"");
   let p,status,expression;
   try{p=await runner.proposeExpression(prompt)}catch{status="MODEL_REJECTED"}
   if(!status){try{if(p?.role!=="Developer"||p.kind!=="untrusted-expression")throw Error("invalid proposal");normalizeExpression(p.summary);expression=p.summary}catch{status="GRAMMAR_REJECTED"}}
   let hidden={clean:false,matched:0},replay={clean:false,matched:0};
   if(!status){
    hidden=await evaluate(sandbox,expression,holdouts,t.expected);
    replay=await evaluate(sandbox,expression,diagnostics,t.expected);
    status=hidden.clean&&replay.clean&&hidden.matched===holdouts.length&&replay.matched===diagnostics.length?"PASS":"INCORRECT";
   }
   const row=Object.freeze({id:t.id,status,seedMatched:matched,matched:hidden.matched,cases:holdouts.length,replayMatched:replay.matched,replayCases:diagnostics.length,elapsedMs:Math.round(performance.now()-begin)});
   rows.push(row);onResult(Object.freeze({mode,...row}));
  }
  const budget=runner.status();if(budget.attempted!==tasks.length)throw Error("incomplete repair budget");
  arms[mode]=Object.freeze({rows:Object.freeze(rows),solved:rows.filter(r=>r.status==="PASS").length,total:tasks.length,matched:rows.reduce((n,r)=>n+r.matched,0),cases:tasks.length*holdouts.length,replayMatched:rows.reduce((n,r)=>n+r.replayMatched,0),replayCases:tasks.length*diagnostics.length,budget,elapsedMs:Math.round(performance.now()-start)});
 }
 return Object.freeze({pass,order:Object.freeze(order),...arms,delta:arms.counterexample.solved-arms.counts.solved});
}
