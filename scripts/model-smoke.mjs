import assert from "node:assert/strict";
import {createLocalModelRunner} from "../src/model-runner.mjs";
const runner=createLocalModelRunner({maxCalls:3,maxTokens:96,contextTokens:1024,timeoutMs:90000});
for(const role of ["Director","Developer","Inspector"]){
 const p=await runner.propose(role,"Synthetic experiment: propose a short step to check a function that adds two integers. Do not claim it was executed.");
 assert.ok(p.summary.trim());assert.equal(p.kind,"untrusted-proposal");
 console.log("LIVE_MODEL "+role+" PASS; model="+p.model+"; generated="+p.generatedTokens+"; prompt="+p.promptTokens);
}
console.log("LIVE_MODEL_BUDGET "+JSON.stringify(runner.status()));
