import assert from "node:assert/strict";
import {mkdtempSync,rmSync,chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {createRoleRuntime} from "../src/role-runtime.mjs";
import {createSandbox} from "../src/sandbox.mjs";
import {openExperimentMemory} from "../src/experiment-memory.mjs";
import {runRememberedExperiment} from "../src/memory-experiment.mjs";
const model="qwen2.5-coder:1.5b",models={Director:model,Developer:model,Inspector:model};
const root=mkdtempSync(join(tmpdir(),"g-memory-live-"));chmodSync(root,0o700);const key=randomBytes(32);
try{
 const runtime=createRoleRuntime({models,maxAttempts:2});
 let first=true;
 // Dedicated fault-injection experiment: a known incorrect seed, never attributed to the model.
 const runner={...runtime,async proposeExpression(task){if(first){first=false;console.log("REPAIR_SEED FIXTURE a-b (not model-generated)");return {role:"Developer",kind:"untrusted-expression",summary:"a-b"}}console.log("REPAIR_MODEL Developer correction");return runtime.proposeExpression(task)}};
 const candidateSha=process.env.G_CANDIDATE_SHA;
 const result=await runRememberedExperiment({memory:openExperimentMemory(root,key),id:"repair",candidateSha,runner,sandbox:createSandbox(),onAttempt:e=>console.log("MEMORY_ATTEMPT "+JSON.stringify(e))});
 const restored=openExperimentMemory(root,key).recover("repair");
 assert.deepEqual(restored,result.recovered);
 assert.equal(restored.state,"HISTORICAL_COMPLETE");
 assert.equal(restored.attempts.length,2);
 assert.equal(restored.attempts[0].state,"EXPERIMENT_FAILED");
 assert.equal(restored.attempts[1].state,"EXPERIMENT_PASSED");
 assert.equal(restored.attempts[1].baselineMatched,23);
 assert.equal(restored.attempts[1].reviewMatched,4);
 assert.equal(restored.attempts[1].replayMatched,27);
 assert.equal(result.result.budget.attempted,5);
 assert.throws(()=>openExperimentMemory(root,key).begin("repair",restored.identity));
 console.log("MEMORY_REPAIR PASS "+JSON.stringify({result:restored.result,attempts:restored.attempts,budget:result.result.budget}));
}finally{rmSync(root,{recursive:true,force:true})}
