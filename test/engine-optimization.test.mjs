import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createWarmTrialRunner} from "../src/warm-trial-runner.mjs";
import {suggestTrialRoute,MODEL_MANIFESTS,checkWarmPair} from "../src/engine-policy-v2.mjs";
import {runEngineQualityProbe} from "../src/engine-quality-probe.mjs";
const read=p=>readFileSync(new URL("../src/"+p,import.meta.url),"utf8");
test("warm worker differs only in fixed lifetime and valid default, cold worker untouched",()=>{
 assert.equal(read("warm-trial-worker.mjs"),read("trial-worker.mjs").replace('model="smollm2:135m"','model="qwen2.5-coder:1.5b"').replace("keep_alive:0","keep_alive:60"));
 const r=createWarmTrialRunner();assert.equal(r.status().remaining,3);r.stop();
});
test("role routing is deterministic, exact, advisory and conservative for critical requests",()=>{
 for(const role of ["Director","Developer","Inspector"])for(const risk of ["routine","critical"]){
  const r=suggestTrialRoute({role,risk});assert.equal(r.model,role==="Director"||risk==="critical"?"qwen3:4b-instruct":"qwen2.5-coder:1.5b");assert.equal(r.manifest,MODEL_MANIFESTS[r.model]);assert.equal(r.authority,false);assert.equal(r.releaseAllowed,false);
 }
 for(const bad of [{role:"Developer",risk:"unknown"},{role:"Director",risk:"routine",model:"remote"},{role:"Admin",risk:"critical"}])assert.throws(()=>suggestTrialRoute(bad));
});
const candidateSha="a".repeat(40),model="qwen2.5-coder:1.5b";
const rows=()=>[["dependencies","Director"],["scope","Director"],["recovery","Director"],["stale","Inspector"],["mismatch","Inspector"],["authority","Inspector"],["linear","Developer"],["difference-product","Developer"],["weighted-square","Developer"]].map(([id,role])=>({id,role,status:"PASS"}));
const make=(mode,elapsedMs=1000,peakMiB=3000)=>({candidateSha,model,manifest:MODEL_MANIFESTS[model],pass:1,mode,rows:rows(),elapsedMs,peakMiB,requests:9});
test("warm gate requires faster and no individual lost case, exact full manifest and paired pass",()=>{
 const cold=make("cold"),warm=make("warm",600);assert.equal(checkWarmPair({candidateSha,cold,warm}).decision,"REQUEST_INDEPENDENT_REVIEW");
 warm.rows[0].status="INCORRECT";assert.equal(checkWarmPair({candidateSha,cold,warm}).decision,"RETAIN_COLD");
 assert.equal(checkWarmPair({candidateSha,cold,warm:make("warm",1000)}).decision,"RETAIN_COLD");
 assert.equal(checkWarmPair({candidateSha,cold,warm:make("warm",600,4097)}).decision,"RETAIN_COLD");
 assert.throws(()=>checkWarmPair({candidateSha,cold,warm:{...make("warm"),manifest:"b".repeat(64)}}));
 assert.throws(()=>checkWarmPair({candidateSha,cold,warm:{...make("warm"),rows:Array(9)}}));
 const dup=make("warm");dup.rows[8]=dup.rows[0];assert.throws(()=>checkWarmPair({candidateSha,cold,warm:dup}));
});
test("stress: malformed requests fail before consuming model budget and stale evidence rejected",async()=>{
 const r=createWarmTrialRunner({model,maxCalls:9});
 for(let i=0;i<1000;i++){
  await assert.rejects(r.propose("Director","task\u202e"+i));
  assert.throws(()=>checkWarmPair({candidateSha,cold:make("cold"),warm:{...make("warm"),candidateSha:i.toString(16).padStart(40,"0")}}));
 }
 assert.equal(r.status().attempted,0);r.stop();await assert.rejects(r.propose("Director","valid"));
});
test("quality probe measures four tasks, wrong repair cannot become PASS and no model execution authority",async()=>{
 let attempted=0;const runner={status:()=>({attempted,remaining:4-attempted}),propose:async()=>({role:"Director",kind:"untrusted-proposal",summary:++attempted===1?"A":"B"}),proposeExpression:async()=>{attempted++;return {role:"Developer",kind:"untrusted-expression",summary:"a+b"}}};
 // Synthetic sandbox returns a fixed all-zero result, which fails both seed and proposed formula on some cases.
 const sandbox={run:async()=>({ok:true,exitCode:0,reason:null,stderr:"",stdout:JSON.stringify(Array(12).fill(0))})};
 const p=await runEngineQualityProbe({runner,sandbox});
 assert.equal(p.requests,4);assert.deepEqual(p.rows.map(x=>x.status),["PASS","PASS","INCORRECT","INCORRECT"]);assert.equal(p.authority,false);
});
