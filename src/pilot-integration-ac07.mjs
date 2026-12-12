// Read-only compatibility audit. Historical evidence is not current release authority.
import {createHash} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {cleanPilotEvidence} from "./pilot-evidence.mjs";
import {evaluatePilotLearning} from "./pilot-learning-trial.mjs";
const need=(v,m)=>{if(!v)throw Error(m)};
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const sha=b=>createHash("sha256").update(b).digest("hex");
// Match the trusted Python controller digest: sorted keys, compact JSON, ASCII escaped.
function canonical(v){
 if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
 if(v!==null&&typeof v==="object")return "{"+Object.keys(v).sort().map(k=>canonical(k)+":"+canonical(v[k])).join(",")+"}";
 return JSON.stringify(v).replace(/[\u007f-\uffff]/g,c=>"\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
}
export const PINS=Object.freeze({
 auditSha:"49e06a796e535d778ac283bec1fd10f4200690bc",auditRun:"49004849628",auditAttempt:"1",
 payloadSha:"b3b35e8ba5aa9ce9f3c9a2283aa9cf3baad3b4ef37eeab2e3825ae5915855450",
 auditHead:"e4bdd04df263ceb610ac251a78ac1ac4e9e90e5209000e4febe0e83061469968",sequence:14,
 learningSha:"f6950b3171b2235505475523dc46844dfadeb892",learningRun:49016863488,
 pilotSha:"86ba43821411c64559030a4be89c103202c4ed00",appSha:"c29c444caca815112b9a87504a1c8e2bcdd7e0e8",
 registrySha:"c6bfafc14c334b0c378c0487b4f626f03c64592f",manifest:"0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0",
 mappingSha:"7c1507c20d3889bc70b4858834e561ac7c28b259652c8f40b08c141af1a1f5bc"
});
export function verifyHistoricalAudit(a,verifyEvidence){
 need(typeof verifyEvidence==="function"&&typeof a?.payloadGzip==="string"&&a.payloadGzip.length<=16384&&typeof a.verifiedOutput==="string"&&Buffer.byteLength(a.verifiedOutput)<=8192,"bounded public audit evidence required");
 const raw=gunzipSync(Buffer.from(a.payloadGzip,"base64"),{maxOutputLength:262144});
 need(sha(raw)===PINS.payloadSha,"historical export hash mismatch");
 const p=JSON.parse(raw.toString("utf8"));
 need(p.candidate===PINS.auditSha&&p.runId===PINS.auditRun&&p.runAttempt===PINS.auditAttempt,"historical audit scope mismatch");
 const state=verifyEvidence(p.evidence,p.receipt);
 need(state.sequence===PINS.sequence&&state.head===PINS.auditHead,"historical checkpoint mismatch");
 const requestDigest=sha(canonical({action:"pilot.development",details:{task:"calendar-search"}}));
 const requests=p.evidence.records.filter(r=>r.kind==="REQUEST"&&r.payloadDigest===requestDigest);
 need(requests.length===1,"missing audited development request");
 const last=p.evidence.records.at(-1);
 need(last.kind==="RESULT"&&last.payloadDigest===sha(canonical({request:requests[0].operationId,result:{verifiedOutput:a.verifiedOutput}})),"signed development output mismatch");
 const matches=a.verifiedOutput.split("\n").filter(x=>x.startsWith("PILOT_APP_OK "));
 need(matches.length===1&&matches[0]==="PILOT_APP_OK baseline=expected_failure checks=11 original_unchanged=true archive_unchanged=true candidate_sha256="+PINS.mappingSha,"audited candidate mismatch");
 return Object.freeze({sequence:state.sequence,head:state.head,candidateSha256:PINS.mappingSha,scope:"mapping-only",historical:true,authority:false});
}
export function assessPilotIntegration({bundle,verifyEvidence}){
 const audit=verifyHistoricalAudit(bundle.audit,verifyEvidence),x=bundle.exchange,i=x?.identity;
 need(x.candidateSha===PINS.learningSha&&i.pilotSha===PINS.pilotSha&&i.appSha===PINS.appSha&&i.registrySha===PINS.registrySha&&i.modelManifest===PINS.manifest&&i.runId===PINS.learningRun&&i.runAttempt===1&&x.receipts===3&&x.reopen===true&&x.restore===true&&x.staleExcluded===true&&x.authority===false&&x.releaseAllowed===false,"historical exchange scope mismatch");
 const memory=cleanPilotEvidence({identity:i,receipts:bundle.receipts,authority:false,releaseAllowed:false});
 need(memory.receipts[0].candidate_sha256===audit.candidateSha256,"mapping output differs between branches");
 const t=bundle.learning,result=evaluatePilotLearning(t.rows);
 need(t.trainingRun===49013273429&&t.requests===8&&t.budget?.attempted===8&&t.budget.remaining===0&&t.budget.maxRequestedGeneratedTokens===512&&t.authority===false&&equal(t.result,result)&&result.healthy===true&&result.decision==="RETAIN_BASELINE","historical learning evidence mismatch");
 return Object.freeze({historical:true,matchingMappingOutput:true,auditRecords:audit.sequence,reviewedTasks:3,auditedTasks:1,baseline:result.baseline,experience:result.experience,decision:"BLOCK_RELEASE",blockers:Object.freeze(["CLOUD_QUOTA_AND_MODEL_GATE","GENERAL_MODEL_QUALITY_GATE","LEARNING_GAIN_NOT_PROVEN","MULTI_TASK_SIGNED_AUDIT_MISSING","SAME_CANDIDATE_FULL_INTEGRATION_MISSING","INDEPENDENT_INSPECTOR_AND_RETENTION_MISSING","DURABLE_PRODUCTION_RECOVERY_AND_DEVICE_TESTS_MISSING","STABLE_ZIP_AND_EXPLICIT_RELEASE_APPROVAL_MISSING"]),authority:false,releaseAllowed:false,automaticPromotion:false});
}
