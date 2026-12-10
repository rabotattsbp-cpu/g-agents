import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {openExperimentMemory} from "../src/experiment-memory.mjs";
import {createLocalModelRunner} from "../src/model-runner.mjs";
import {createKnowledgeLearning} from "../src/knowledge-learning.mjs";
const pass=Number(process.env.G_PASS),candidateSha=process.env.G_CANDIDATE_SHA,registrySha=process.env.G_REGISTRY_SHA;
const model="qwen2.5-coder:1.5b",models={Director:model,Developer:model,Inspector:model},context={candidateSha,registrySha,models};
const root=mkdtempSync(join(tmpdir(),"g-knowledge-trial-"));chmodSync(root,0o700);
try{
 const memory=openExperimentMemory(root,randomBytes(32)),s=memory.begin("synthetic-training-fixture",{candidateSha,models,task:"synthetic-addition-v1"});
 // Explicit synthetic historical counts: not attributed to a real model.
 s.attempt({attempt:1,state:"EXPERIMENT_FAILED",replayCases:0,replayMatched:0,expressionHash:"b".repeat(64),baselineMatched:1,baselineCases:23,reviewMatched:1,reviewCases:4,sandboxRuns:2});s.finish("EXPERIMENT_FAILED");
 const learning=createKnowledgeLearning({memory,sessionIds:["synthetic-training-fixture"],context});
 const trial=await learning.runTrial({createRunner:()=>createLocalModelRunner({model,maxCalls:9,maxTokens:256,contextTokens:1024,timeoutMs:90000}),pass,currentContext:context});
 assert.equal(trial.requests,18);assert.equal(trial.verified,false);assert.equal(trial.releaseAllowed,false);
 console.log("KNOWLEDGE_TRIAL "+JSON.stringify({pass,model,training:"SYNTHETIC_HISTORY",baseline:trial.baseline.filter(x=>x.passed).length,guided:trial.guided.filter(x=>x.passed).length,regressions:trial.regressions,eligibleRoles:trial.eligibleRoles,requests:trial.requests}));
}finally{rmSync(root,{recursive:true,force:true})}
