import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {createRoleRuntime} from "../src/role-runtime.mjs";
import {createLocalModelRunner} from "../src/model-runner.mjs";
import {createSandbox} from "../src/sandbox.mjs";
import {openExperimentMemory} from "../src/experiment-memory.mjs";
import {runRememberedExperiment} from "../src/memory-experiment.mjs";
import {retrieveExperience} from "../src/experience.mjs";
import {runExperienceBenchmark} from "../src/experience-benchmark.mjs";
const pass=Number(process.env.G_PASS),candidateSha=process.env.G_CANDIDATE_SHA;
assert.ok([1,2,3,4].includes(pass));
const model="qwen2.5-coder:1.5b",models={Director:model,Developer:model,Inspector:model};
const root=mkdtempSync(join(tmpdir(),"g-experience-bench-"));chmodSync(root,0o700);const key=randomBytes(32);
try{
 const runtime=createRoleRuntime({models,maxAttempts:2});let first=true;
 const runner={...runtime,async proposeExpression(task){if(first){first=false;console.log("AB_TRAINING_SEED FIXTURE a-b (not model-generated)");return {role:"Developer",kind:"untrusted-expression",summary:"a-b"}}return runtime.proposeExpression(task)}};
 const history=await runRememberedExperiment({memory:openExperimentMemory(root,key),id:"repair",candidateSha,runner,sandbox:createSandbox()});
 assert.equal(history.result.state,"EXPERIMENT_PASSED");assert.equal(history.result.attempts.length,2);assert.equal(history.result.attempts[1].replayMatched,27);assert.equal(history.result.budget.attempted,5);
 const experience=retrieveExperience({memory:openExperimentMemory(root,key),sessionIds:["repair"],candidateSha,models});
 assert.equal(experience.repaired,1);console.log("AB_HISTORY "+JSON.stringify(experience));
 const result=await runExperienceBenchmark({experience,pass,createRunner:()=>createLocalModelRunner({model,maxCalls:10,maxTokens:256,contextTokens:1024,timeoutMs:90000}),createSandbox,onResult:row=>console.log("AB_TASK "+JSON.stringify({pass,...row}))});
 console.log("AB_RESULT "+JSON.stringify({model,...result}));
 assert.equal(result.with.budget.attempted,10);assert.equal(result.without.budget.attempted,10);
 // Public numeric evidence; no raw model output or private data. Emit only after all existing assertions.
 const score=result.with.roles;
 for(const role of ["Director","Developer","Inspector"]){assert.equal(score[role].total,3);assert.ok(Number.isInteger(score[role].solved)&&score[role].solved>=0&&score[role].solved<=3)}
 assert.ok(/^[a-f0-9]{40}$/.test(candidateSha));assert.ok(["PASS","INCORRECT","MODEL_REJECTED","GRAMMAR_REJECTED"].includes(result.with.repair.status));
 const evidence={schema:1,sha:candidateSha,pass,model,director:score.Director.solved,developer:score.Developer.solved+Number(result.with.repair.status==="PASS"),inspector:score.Inspector.solved};
 console.log("::notice file=scripts/experience-benchmark.mjs,line=1,title=G_METRICS_V1::"+JSON.stringify(evidence));
 // A measured wrong model answer is a valid observation, never a release pass.
}finally{rmSync(root,{recursive:true,force:true})}
