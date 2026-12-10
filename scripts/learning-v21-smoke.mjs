import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
import {performance} from "node:perf_hooks";
import {createWarmTrialRunner} from "../src/warm-trial-runner.mjs";
import {createSandbox} from "../src/sandbox.mjs";
import {runLearningTrialV21} from "../src/learning-trial-v21.mjs";
import {diagnoseProposal} from "../src/learning-diagnostics.mjs";
import {deriveLearningPolicy,LEARNING_TRAINING_SHA} from "../src/learning-v2.mjs";
import {MODEL_MANIFESTS} from "../src/engine-policy-v2.mjs";
const [model,passText,manifest,output]=process.argv.slice(2),pass=Number(passText),candidateSha=process.env.G_CANDIDATE_SHA,registrySha=process.env.G_REGISTRY_SHA;
assert.ok([1,2,3].includes(pass));assert.ok(Object.hasOwn(MODEL_MANIFESTS,model));assert.equal(manifest,MODEL_MANIFESTS[model]);
const training=JSON.parse(readFileSync(new URL("../fixtures/learning-v2-history.json",import.meta.url),"utf8"));
const policy=deriveLearningPolicy({training,candidateSha,registrySha});assert.equal(policy.strategy,"DIRECT_FORMAL_REPAIR");
const config={model,maxTokens:256,contextTokens:1024,timeoutMs:90000};
const control=createWarmTrialRunner({...config,maxCalls:1});
let proposal=null;try{proposal=await control.proposeExpression("Repair the previous expression 2*a*a+b*b. Requirement: Add a and b, square the sum, then double the result. Return only the corrected expression.")}catch{}
assert.equal(control.status().attempted,1);
const d=diagnoseProposal(proposal,model,"2*(a+b)*(a+b)");
console.log("LEARNING_REPRO "+JSON.stringify({model,pass,status:d.status,reason:d.reason,hash:d.hash}));
const result={};
for(const suite of ["regression","fresh"]){
 const start=performance.now(),runner=createWarmTrialRunner({...config,maxCalls:6});
 const r=await runLearningTrialV21({runner,sandbox:createSandbox(),model,suite,onDiagnostic:row=>console.log("LEARNING_DIAGNOSTIC "+JSON.stringify({model,pass,suite,...row}))});
 assert.equal(r.requests,6);assert.equal(r.rows.length,3);assert.equal(runner.status().attempted,6);
 result[suite]={candidateSha,registrySha,trainingSha:LEARNING_TRAINING_SHA,model,manifest,pass,rows:r.rows,requests:r.requests,elapsedMs:Math.max(1,Math.round(performance.now()-start)),authority:false};
}
writeFileSync(output,JSON.stringify(result),{flag:"wx",mode:0o600});
