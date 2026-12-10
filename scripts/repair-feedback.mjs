import assert from "node:assert/strict";
import {createLocalModelRunner} from "../src/model-runner.mjs";
import {createSandbox} from "../src/sandbox.mjs";
import {runRepairFeedbackBenchmark} from "../src/repair-feedback.mjs";
const pass=Number(process.env.G_PASS),model="qwen2.5-coder:1.5b";
const result=await runRepairFeedbackBenchmark({pass,createRunner:()=>createLocalModelRunner({model,maxCalls:3,maxTokens:256,contextTokens:1024,timeoutMs:90000}),createSandbox,onResult:row=>console.log("REPAIR_FEEDBACK_TASK "+JSON.stringify({pass,...row}))});
assert.equal(result.counts.budget.attempted,3);assert.equal(result.counterexample.budget.attempted,3);
assert.equal(result.counts.cases,36);assert.equal(result.counterexample.replayCases,12);
console.log("REPAIR_FEEDBACK_RESULT "+JSON.stringify({model,...result}));
// Benchmark completion is not approval of any candidate. No forced win, no replacement.
