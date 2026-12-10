import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {performance} from "node:perf_hooks";
import {createWarmTrialRunner} from "../src/warm-trial-runner.mjs";
import {createSandbox} from "../src/sandbox.mjs";
import {runLearningTrialV22} from "../src/learning-trial-v22.mjs";
import {deriveLearningPolicy,LEARNING_TRAINING_SHA} from "../src/learning-v2.mjs";
import {MODEL_MANIFESTS} from "../src/engine-policy-v2.mjs";
const [model,passText,manifest,output]=process.argv.slice(2),pass=Number(passText),candidateSha=process.env.G_CANDIDATE_SHA,registrySha=process.env.G_REGISTRY_SHA;
assert.ok([1,2,3].includes(pass));assert.ok(Object.hasOwn(MODEL_MANIFESTS,model));assert.equal(manifest,MODEL_MANIFESTS[model]);
const training=JSON.parse(readFileSync(new URL("../fixtures/learning-v2-history.json",import.meta.url),"utf8"));
const policy=deriveLearningPolicy({training,candidateSha,registrySha});assert.equal(policy.strategy,"DIRECT_FORMAL_REPAIR");
const config={model,maxTokens:256,contextTokens:1024,timeoutMs:90000};
const result={};
for(const suite of ["regression","fresh"]){
 const start=performance.now(),runner=createWarmTrialRunner({...config,maxCalls:9});
 const r=await runLearningTrialV22({runner,sandbox:createSandbox(),model,suite,onDiagnostic:row=>console.log("LEARNING_V22_DIAGNOSTIC "+JSON.stringify({model,pass,suite,...row}))});
 assert.ok(r.requests>=6&&r.requests<=9);assert.equal(r.rows.length,3);assert.equal(runner.status().attempted,r.requests);
 result[suite]={candidateSha,registrySha,trainingSha:LEARNING_TRAINING_SHA,model,manifest,pass,rows:r.rows,requests:r.requests,elapsedMs:Math.max(1,Math.round(performance.now()-start)),authority:false};
}
writeFileSync(output,JSON.stringify(result),{flag:"wx",mode:0o600});
