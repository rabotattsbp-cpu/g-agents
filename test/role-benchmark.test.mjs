import test from "node:test";
import assert from "node:assert/strict";
import {runRoleBenchmark} from "../src/role-benchmark.mjs";
function fixture({wrong=false,invalid=false,infra=false}={}){
 let calls=0,runs=0;
 const answers=["B","C","A","A","B","C"];
 const formulas=["3*a+2*b-5","(a+b)*(a-b)","a*a-2*b*b+1"];
 const refs=[(a,b)=>3*a+2*b-5,(a,b)=>(a+b)*(a-b),(a,b)=>a*a-2*b*b+1];
 const runner={async propose(role){const i=calls++;return {role,kind:"untrusted-proposal",summary:invalid?"A\n":wrong?({A:"B",B:"C",C:"A"}[answers[i]]):answers[i]}},async proposeExpression(){const i=calls++-6;return {role:"Developer",kind:"untrusted-expression",summary:invalid?"process.exit()":formulas[i]}},status(){return {attempted:calls}}};
 const sandbox={async run(code,limits){if(infra)throw Error("sandbox infrastructure failure");const i=runs++;assert.deepEqual(limits,{timeoutMs:10000,outputBytes:1024});const pairs=JSON.parse(code.slice("const pairs=".length,code.indexOf(";const f=")));return {ok:true,exitCode:0,reason:null,stderr:"",stdout:JSON.stringify(pairs.map(([a,b])=>refs[i](a,b)+(wrong?1:0)))}}};
 return {runner,sandbox,count:()=>runs}
}
test("role scores are separate and all nine calls counted",async()=>{const f=fixture(),r=await runRoleBenchmark(f);for(const role of ["Director","Developer","Inspector"]){assert.equal(r.roles[role].solved,3);assert.equal(r.roles[role].total,3)}assert.equal(r.budget.attempted,9);assert.equal(f.count(),3)});
test("incorrect answers and code fail role scores",async()=>{const r=await runRoleBenchmark(fixture({wrong:true}));for(const role of ["Director","Developer","Inspector"])assert.equal(r.roles[role].solved,0)});
test("strict response format and unsafe expressions fail without sandbox execution",async()=>{const f=fixture({invalid:true}),r=await runRoleBenchmark(f);assert.equal(f.count(),0);assert.equal(r.rows.filter(x=>x.status==="FORMAT_REJECTED").length,6);assert.equal(r.rows.filter(x=>x.status==="GRAMMAR_REJECTED").length,3)});
test("infrastructure failure aborts role evaluation",async()=>{await assert.rejects(runRoleBenchmark(fixture({infra:true})),/infrastructure/)});
