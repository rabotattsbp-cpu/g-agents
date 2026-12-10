import test from "node:test";
import assert from "node:assert/strict";
import {createLocalE5Encoder,E5_REVISION} from "../src/e5-local.mjs";
import {evaluateModelCandidate} from "../src/engine-evaluation.mjs";
test("local E5 rejects bad configuration and inputs without spending budget",async()=>{
 assert.throws(()=>createLocalE5Encoder({python:"python",root:"/tmp"}));
 const e=createLocalE5Encoder({python:"/nonexistent-g-e5",root:"/tmp",maxBatches:1});
 assert.equal(e.revision,E5_REVISION);
 for(const x of [[],Array(1),["no prefix"],["query: "+ "x".repeat(1025)],["query: x\u202e"]])await assert.rejects(e.encode(x));
 assert.equal(e.status().calls,0);
 await assert.rejects(e.encode(["query: valid"]),/inference failed/);
 assert.equal(e.status().calls,1);assert.equal(e.status().stopped,true);
 await assert.rejects(e.encode(["query: valid"]));assert.equal(e.status().calls,1);
});
const candidateSha="a".repeat(40);
const record=(model,manifest,score,peakMiB=3000)=>({model,manifest:manifest.repeat(64),candidateSha,passes:[1,2,3].map(pass=>({pass,roles:{Director:score,Developer:score,Inspector:score},elapsedMs:1000,peakMiB,requests:9}))});
const baseline=record("qwen2.5-coder:1.5b","b",2);
test("model engine requires gain without per-pass role regression, never auto-promotes",()=>{
 const candidate=record("qwen3:4b-instruct","c",3),r=evaluateModelCandidate({candidateSha,baseline,candidate});
 assert.equal(r.decision,"REQUEST_INDEPENDENT_REVIEW");assert.equal(r.verified,false);assert.equal(r.automaticPromotion,false);
 candidate.passes[0].roles.Inspector=1;
 assert.equal(evaluateModelCandidate({candidateSha,baseline,candidate}).decision,"RETAIN_BASELINE");
 assert.equal(evaluateModelCandidate({candidateSha,baseline,candidate:record("qwen3:4b-instruct","c",3,4097)}).decision,"RETAIN_BASELINE");
});
test("model engine rejects stale, incomplete and forged-shape results; stress 1000",()=>{
 const candidate=record("qwen3:4b-instruct","c",3);
 for(let i=0;i<1000;i++)assert.throws(()=>evaluateModelCandidate({candidateSha,baseline,candidate:{...candidate,candidateSha:i.toString(16).padStart(40,"0")}}));
 assert.throws(()=>evaluateModelCandidate({candidateSha,baseline,candidate:{...candidate,passes:Array(3)}}));
 assert.throws(()=>evaluateModelCandidate({candidateSha,baseline,candidate:{...candidate,verified:true}}));
});
