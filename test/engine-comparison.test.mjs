import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createTrialModelRunner} from "../src/trial-runner.mjs";
const old='["smollm2:135m","smollm2:360m","qwen2.5-coder:0.5b","qwen2.5-coder:1.5b"]',pair='["qwen2.5-coder:1.5b","qwen3:4b-instruct"]';
const read=p=>readFileSync(new URL("../src/"+p,import.meta.url),"utf8");
test("experimental runner preserves existing protocol and never changes production model allowlist",()=>{
 assert.equal(read("trial-runner.mjs"),read("model-runner.mjs").replace(old,pair).replace("./model-worker.mjs","./trial-worker.mjs").replace("createLocalModelRunner","createTrialModelRunner"));
 assert.equal(read("trial-worker.mjs"),read("model-worker.mjs").replace(old,pair));
});
test("experimental runner allows exactly the two compared models and rejects unsafe budgets",()=>{
 for(const model of ["qwen2.5-coder:1.5b","qwen3:4b-instruct"]){
  const r=createTrialModelRunner({model,maxCalls:9,maxTokens:256,contextTokens:1024});
  assert.equal(r.status().remaining,9);assert.equal(r.status().maxRequestedGeneratedTokens,2304);
  r.stop();assert.equal(r.status().stopped,true);
 }
 for(const model of ["qwen3:latest","qwen3:4b-thinking","remote","qwen2.5-coder:0.5b"])assert.throws(()=>createTrialModelRunner({model}));
 assert.throws(()=>createTrialModelRunner({model:"qwen3:4b-instruct",maxCalls:13}));
});
test("stress: 1000 invalid requests cannot consume candidate budget",async()=>{
 const r=createTrialModelRunner({model:"qwen3:4b-instruct",maxCalls:9});
 for(let i=0;i<1000;i++)await assert.rejects(r.propose("Other","task"+i));
 assert.equal(r.status().attempted,0);r.stop();await assert.rejects(r.propose("Director","task"));assert.equal(r.status().attempted,0);
});
