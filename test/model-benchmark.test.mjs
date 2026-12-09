import test from "node:test";
import assert from "node:assert/strict";
import {runModelBenchmark,benchmarkTaskIds} from "../src/model-benchmark.mjs";
const reference=[(a,b)=>a+b,(a,b)=>a-b,(a,b)=>a*b,(a,b)=>2*a-b+7,(a,b)=>a*a+b*b,(a,b)=>(a-b)*(a-b)];
function fixture({wrong=false,invalid=false,rejected=false,infra=false}={}){
 let calls=0,runs=0;
 const runner={async proposeExpression(){const i=calls++;if(rejected&&i===0)throw Error("model worker failed: CONTENT_JSON");return {role:"Developer",kind:"untrusted-expression",summary:invalid&&i===0?"a;exit()":"a+b"}},status(){return {attempted:calls}}};
 const sandbox={async run(code,limits){runs++;if(infra)throw Error("sandbox infrastructure failure");assert.deepEqual(limits,{timeoutMs:10000,outputBytes:1024});const pairs=JSON.parse(code.slice("const pairs=".length,code.indexOf(";const f=")));return {ok:true,exitCode:0,reason:null,stderr:"",stdout:JSON.stringify(pairs.map(([a,b])=>reference[calls-1](a,b)+(wrong?1:0)))}}};
 return {runner,sandbox,count:()=>runs}
}
test("benchmark scores six tasks against identical fixed inputs and independent expected outputs",async()=>{const f=fixture();const r=await runModelBenchmark(f);assert.equal(r.solved,6);assert.equal(r.matched,72);assert.equal(r.cases,72);assert.deepEqual(r.rows.map(x=>x.id),benchmarkTaskIds);assert.equal(f.count(),6)});
test("incorrect outputs never count as a solved task",async()=>{const r=await runModelBenchmark(fixture({wrong:true}));assert.equal(r.solved,0);assert.equal(r.matched,0)});
test("invalid or rejected model answers count as failures without executing unsafe text",async()=>{for(const opts of [{invalid:true},{rejected:true}]){const f=fixture(opts),r=await runModelBenchmark(f);assert.equal(r.solved,5);assert.equal(r.rows[0].matched,0);assert.equal(f.count(),5);assert.equal(r.budget.attempted,6)}});
test("infrastructure errors abort rather than masquerade as model scores",async()=>{await assert.rejects(runModelBenchmark(fixture({infra:true})),/infrastructure/)});
