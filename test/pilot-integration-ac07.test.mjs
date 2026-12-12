import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {assessPilotIntegration,verifyHistoricalAudit} from "../src/pilot-integration-ac07.mjs";
const bundle=JSON.parse(readFileSync(new URL("../fixtures/ac07-integration-evidence.json",import.meta.url),"utf8"));
// Unit tests inject a verifier double to check the adapter's own fail-closed
// behavior. Actual cryptographic verification is a separate CI integration step.
const stub=(e,p)=>({sequence:e.sequence,head:e.head});
test("historical comparison blocks release despite matching output",()=>{
 const r=assessPilotIntegration({bundle,verifyEvidence:stub});assert.equal(r.matchingMappingOutput,true);assert.equal(r.auditedTasks,1);assert.equal(r.reviewedTasks,3);assert.equal(r.decision,"BLOCK_RELEASE");assert.equal(r.releaseAllowed,false);
});
test("tampered export or signed output fails closed",()=>{
 for(const a of [{...bundle.audit,payloadGzip:bundle.audit.payloadGzip.slice(0,-12)},{...bundle.audit,verifiedOutput:bundle.audit.verifiedOutput.replace("checks=11","checks=12")}])assert.throws(()=>verifyHistoricalAudit(a,stub));
 assert.throws(()=>verifyHistoricalAudit(bundle.audit,()=>{throw Error("signature invalid")}));
});
test("wrong identity, forged learning result and mismatching mapping rejected",()=>{
 for(const change of [
  b=>b.exchange.identity.runId++,b=>b.exchange.releaseAllowed=true,b=>b.receipts[0].candidate_sha256="a".repeat(64),b=>b.learning.result.decision="REQUEST_INDEPENDENT_REVIEW"
 ]){const b=structuredClone(bundle);change(b);assert.throws(()=>assessPilotIntegration({bundle:b,verifyEvidence:stub}))}
});
