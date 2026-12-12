import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {openMemoryV2} from "../src/memory-v2.mjs";
import {createWarmTrialRunner} from "../src/warm-trial-runner.mjs";
import {runPilotLearning} from "../src/pilot-learning-trial.mjs";
const evidence=JSON.parse(readFileSync(new URL("../fixtures/ac05-pilot-history.json",import.meta.url),"utf8"));
assert.equal(evidence.identity.runId,49013273429);
assert.equal(evidence.identity.modelManifest,"0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0");
const root=mkdtempSync(join(tmpdir(),"g-ac06-live-")),key=randomBytes(32);
let memory,runner;
try{
 memory=openMemoryV2({root,key,create:true});memory.importPilotEvidence({id:"ac05",source:{recoverPilot:()=>evidence}});memory.close();memory=openMemoryV2({root,key});
 runner=createWarmTrialRunner({model:"qwen3:4b-instruct",maxCalls:8,maxTokens:64,contextTokens:1024,timeoutMs:45000});
 const trial=await runPilotLearning({memory,identity:evidence.identity,runner});
 console.log("AC06_TRIAL "+JSON.stringify({trainingRun:evidence.identity.runId,...trial,budget:runner.status(),authority:false}));
 assert.equal(trial.result.healthy,true,"inference transport or worker failed");
}finally{runner?.stop();memory?.close();key.fill(0);rmSync(root,{recursive:true,force:true})}
