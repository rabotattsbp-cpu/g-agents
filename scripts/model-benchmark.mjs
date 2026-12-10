import assert from "node:assert/strict";
import {createLocalModelRunner} from "../src/model-runner.mjs";
import {createSandbox} from "../src/sandbox.mjs";
import {runModelBenchmark} from "../src/model-benchmark.mjs";
import {runReviewedCodeExperiment} from "../src/code-review.mjs";
const model=process.argv[2];
assert.ok(["smollm2:135m","smollm2:360m","qwen2.5-coder:0.5b","qwen2.5-coder:1.5b"].includes(model));
const runner=createLocalModelRunner({model,maxCalls:9,maxTokens:256,contextTokens:1024,timeoutMs:90000});
const sandbox=createSandbox();
const r=await runModelBenchmark({runner,sandbox,onResult:row=>console.log("BENCH_TASK "+JSON.stringify({model,...row}))});
assert.equal(r.total,6);assert.equal(r.cases,72);assert.equal(r.budget.attempted,6);
console.log("BENCH_SCORE "+JSON.stringify({model,solved:r.solved,total:r.total,matched:r.matched,cases:r.cases,elapsedMs:r.rows.reduce((a,x)=>a+x.elapsedMs,0),budget:r.budget}));
try{const team=await runReviewedCodeExperiment({runner,sandbox});console.log("BENCH_TEAM "+JSON.stringify({model,state:team.state,baseline:team.evidence,review:team.review,budget:runner.status()}));if(team.state!=="EXPERIMENT_PASSED")process.exitCode=1}
catch(e){console.log("BENCH_TEAM "+JSON.stringify({model,state:"BLOCKED",diagnostic:typeof e?.message==="string"&&/^model worker failed: [A-Z_]+$/.test(e.message)?e.message:"experiment failed",budget:runner.status()}));process.exitCode=1}
