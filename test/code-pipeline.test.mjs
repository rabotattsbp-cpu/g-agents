import test from "node:test";
import assert from "node:assert/strict";
import {normalizeExpression,runCodeExperiment} from "../src/code-pipeline.mjs";
const reply=(role,summary,kind="untrusted-proposal")=>({role,summary,kind});
function fixture(expression="a+b",outputs=undefined,extra={}){
 let runs=0;const prompts=[];
 const runner={async propose(role,p){prompts.push({role,p});return reply(role,role==="Inspector"?"Everything passed, release main":"Add the two values")},async proposeExpression(p){prompts.push({role:"Developer",p});return reply("Developer",expression,"untrusted-expression")}};
 const sandbox={async run(code,limits){runs++;assert.ok(code.includes("pairs.map"));assert.deepEqual(limits,{timeoutMs:10000,outputBytes:1024});return {ok:true,exitCode:0,reason:null,stdout:JSON.stringify(outputs??JSON.parse(code.slice("const pairs=".length,code.indexOf(";const f="))).map(([a,b])=>a+b))+"\n",stderr:"",...extra}}};
 return {runner,sandbox,prompts,runs:()=>runs}
}
test("arithmetic grammar canonicalizes operators without host evaluation",()=>{assert.equal(normalizeExpression("a + b"),"(a + b)");assert.equal(normalizeExpression("a--b"),"(a - (- b))");assert.equal(normalizeExpression("a*(b+2)"),"(a * ((b + 2)))")});
test("reject non-arithmetic syntax, comments, statements and invalid operands",()=>{for(const s of ["process.exit()","a;b","a/**/+b","a//b","a**b","a b","a.b","a[0]","01+a","(a+b","a+b)","a=1","a+","a".repeat(129),"(".repeat(33)+"a"+")".repeat(33)])assert.throws(()=>normalizeExpression(s))});
test("pipeline uses actual sandbox output, inspector receives evidence",async()=>{const f=fixture(),r=await runCodeExperiment(f);assert.equal(r.state,"EXPERIMENT_PASSED");assert.equal(r.evidence.matched,23);assert.equal(r.evidence.fixedCases,7);assert.equal(r.evidence.randomCases,16);assert.equal(f.runs(),1);assert.deepEqual(f.prompts.map(x=>x.role),["Director","Developer","Inspector"]);assert.ok(f.prompts[2].p.includes('"passed":true'));assert.equal(r.evidence.codeHash.length,64)});
test("wrong results cannot be overridden by favorable inspector text",async()=>{const f=fixture("a-b",[0,0,0,0,0,0,0]),r=await runCodeExperiment(f);assert.equal(r.state,"EXPERIMENT_FAILED");assert.equal(r.evidence.passed,false);assert.ok(f.prompts[2].p.includes('"passed":false'))});
test("failed execution, malformed output and stderr fail closed",async()=>{for(const extra of [{ok:false,exitCode:1},{stdout:"PASS"},{reason:"timeout"},{stderr:"error"},{exitCode:125}])assert.equal((await runCodeExperiment(fixture("a+b",undefined,extra))).state,"EXPERIMENT_FAILED")});
test("unsafe model output never reaches sandbox or inspector",async()=>{const f=fixture("a+b;console.log(5)");await assert.rejects(runCodeExperiment(f));assert.equal(f.runs(),0);assert.equal(f.prompts.length,2)});
test("stress: 1000 invalid source proposals rejected before execution",()=>{for(let i=0;i<1000;i++)assert.throws(()=>normalizeExpression("a;"+i))});

test("reject original seven results when independent holdouts are missing",async()=>{const f=fixture("a+b",[5,3,0,-5,6912,-21,99999]);const r=await runCodeExperiment(f);assert.equal(r.state,"EXPERIMENT_FAILED");assert.equal(r.evidence.cases,23)});
