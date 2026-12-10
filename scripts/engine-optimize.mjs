import assert from "node:assert/strict";
import {createTrialModelRunner} from "../src/trial-runner.mjs";
import {createWarmTrialRunner} from "../src/warm-trial-runner.mjs";
import {createSandbox} from "../src/sandbox.mjs";
import {runRoleBenchmark} from "../src/role-benchmark.mjs";
import {runEngineQualityProbe} from "../src/engine-quality-probe.mjs";
import {MODEL_MANIFESTS} from "../src/engine-policy-v2.mjs";
import {performance} from "node:perf_hooks";
import {writeFileSync} from "node:fs";
const [model,passText,manifest,mode,output]=process.argv.slice(2),pass=Number(passText),candidateSha=process.env.G_CANDIDATE_SHA;
assert.ok([1,2,3].includes(pass));assert.match(candidateSha,/^[a-f0-9]{40}$/);assert.ok(Object.hasOwn(MODEL_MANIFESTS,model));assert.equal(manifest,MODEL_MANIFESTS[model]);assert.ok(["cold","warm"].includes(mode));
const create=mode==="cold"?createTrialModelRunner:createWarmTrialRunner;
const runner=create({model,maxCalls:9,maxTokens:256,contextTokens:1024,timeoutMs:90000});
const start=performance.now();
const result=await runRoleBenchmark({runner,sandbox:createSandbox()});
assert.equal(result.budget.attempted,9);assert.equal(result.rows.length,9);
const elapsedMs=Math.max(1,Math.round(performance.now()-start));
const row={candidateSha,model,manifest,pass,mode,rows:result.rows.map(({id,role,status})=>({id,role,status})),elapsedMs,requests:9};
if(mode==="warm"){
 const probe=await runEngineQualityProbe({runner:create({model,maxCalls:4,maxTokens:256,contextTokens:1024,timeoutMs:90000}),sandbox:createSandbox()});
 console.log("ENGINE_QUALITY "+JSON.stringify({candidateSha,model,pass,...probe}));
}
writeFileSync(output,JSON.stringify(row),{flag:"wx",mode:0o600});
