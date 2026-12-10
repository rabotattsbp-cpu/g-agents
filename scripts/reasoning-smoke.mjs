import assert from "node:assert/strict";
import {createLocalModelRunner} from "../src/model-runner.mjs";
import {createSandbox} from "../src/sandbox.mjs";
import {runReasoningExperiment,reasoningTasks} from "../src/reasoning-engine.mjs";
const model="qwen2.5-coder:1.5b",rows=[];
for(const taskId of reasoningTasks){
 const result=await runReasoningExperiment({taskId,runner:createLocalModelRunner({model,maxCalls:4,maxTokens:256,contextTokens:1024,timeoutMs:90000}),sandbox:createSandbox()});
 console.log("REASONING_TASK "+JSON.stringify(result));rows.push(result);
 assert.ok(result.budget.attempted<=4);
 if(result.selected!==null){const chosen=result.rows.find(x=>x.id===result.selected);assert.equal(chosen.baseline.matched,28);assert.equal(chosen.review.matched,4)}
}
assert.equal(rows.length,3);
console.log("REASONING_SCORE "+JSON.stringify({model,baseline:rows.filter(r=>r.baselinePassed).length,reasoning:rows.filter(r=>r.state==="EXPERIMENT_PASSED").length,blocked:rows.filter(r=>r.state==="BLOCKED").length,total:rows.length,requests:rows.reduce((n,r)=>n+r.budget.attempted,0)}));
// Exploratory quality comparison; completion is not approval.
