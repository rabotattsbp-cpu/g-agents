import {performance} from "node:perf_hooks";
import {runRoleBenchmark} from "./role-benchmark.mjs";
import {normalizeExpression} from "./code-pipeline.mjs";
import {attachExperience} from "./experience.mjs";
const pairs=Object.freeze([[2,3],[-4,7],[0,0],[8,-13],[1234,5678],[-9,-12],[100000,-1],[1,0],[0,1],[9,9],[-1000,3],[7,-2]].map(Object.freeze));
const roles=["Director","Developer","Inspector"];
async function evaluate(sandbox,expression){
 const code="const pairs="+JSON.stringify(pairs)+";const f=(a,b)=>("+normalizeExpression(expression)+");console.log(JSON.stringify(pairs.map(([a,b])=>f(a,b))));";
 const r=await sandbox.run(code,{timeoutMs:10000,outputBytes:1024});
 if(!r||typeof r.ok!=="boolean"||typeof r.stdout!=="string"||typeof r.stderr!=="string")throw Error("invalid benchmark sandbox response");
 let values;try{values=JSON.parse(r.stdout)}catch{}
 const clean=r.ok===true&&r.exitCode===0&&r.reason===null&&r.stderr.trim()===""&&Array.isArray(values)&&values.length===pairs.length&&values.every(Number.isSafeInteger);
 return {clean,matched:clean?pairs.filter(([a,b],i)=>values[i]===(a-b)*(a-b)).length:0,cases:pairs.length};
}
async function correction(runner,sandbox){
 // Same deliberately wrong starting code in both arms. Never attributed to a model.
 const seed=await evaluate(sandbox,"a*a-b*b");
 if(!seed.clean||seed.matched===seed.cases)throw Error("invalid correction fixture");
 const started=performance.now();
 let p,status,expression;
 try{p=await runner.proposeExpression("Correct the previous expression a*a-b*b. The task is to subtract b from a, then square the difference. The previous solution passed "+seed.matched+" of "+seed.cases+" checks. Return only the corrected arithmetic expression.")}
 catch{status="MODEL_REJECTED"}
 if(!status){try{if(p?.role!=="Developer"||p.kind!=="untrusted-expression")throw Error("invalid correction");normalizeExpression(p.summary);expression=p.summary}catch{status="GRAMMAR_REJECTED"}}
 const result=status?{clean:false,matched:0,cases:pairs.length}:await evaluate(sandbox,expression);
 return Object.freeze({seedMatched:seed.matched,matched:result.matched,cases:result.cases,status:status??(result.clean&&result.matched===result.cases?"PASS":"INCORRECT"),attempted:1,elapsedMs:Math.round(performance.now()-started)});
}
export async function runExperienceBenchmark({experience,createRunner,createSandbox,pass,onResult=()=>{}}){
 if(![1,2,3,4].includes(pass)||typeof createRunner!=="function"||typeof createSandbox!=="function"||typeof onResult!=="function"||experience?.completed!==1||experience.repaired!==1)throw Error("invalid paired benchmark configuration");
 const order=pass%2===1?["without","with"]:["with","without"],arms={},usedRunners=new Set(),usedSandboxes=new Set();
 for(const mode of order){
  const raw=createRunner(),sandbox=createSandbox();
  if(usedRunners.has(raw)||usedSandboxes.has(sandbox)||raw?.status()?.attempted!==0)throw Error("fresh independent benchmark adapters required");
  usedRunners.add(raw);usedSandboxes.add(sandbox);
  const runner=mode==="with"?attachExperience({runner:raw,experience}):raw;
  const start=performance.now();
  const role=await runRoleBenchmark({runner,sandbox,onResult:row=>onResult(Object.freeze({mode,kind:"role",...row}))});
  if(role.rows.length!==9||role.budget.attempted!==9)throw Error("incomplete role benchmark");
  const repair=await correction(runner,sandbox),budget=runner.status();
  if(budget.attempted!==10)throw Error("incomplete correction budget");
  onResult(Object.freeze({mode,kind:"repair",...repair}));
  arms[mode]=Object.freeze({roles:role.roles,rows:role.rows,repair,budget,elapsedMs:Math.round(performance.now()-start)});
 }
 const delta=Object.freeze(Object.fromEntries(roles.map(r=>[r,arms.with.roles[r].solved-arms.without.roles[r].solved])));
 return Object.freeze({pass,order:Object.freeze(order),without:arms.without,with:arms.with,delta,repairDelta:Number(arms.with.repair.status==="PASS")-Number(arms.without.repair.status==="PASS")});
}
