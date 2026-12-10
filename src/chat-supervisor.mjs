import {createOrchestrator} from "./orchestrator.mjs";
const sha=v=>typeof v==="string"&&v.length===40&&!/[^a-f0-9]/.test(v);
const id=v=>typeof v==="string"&&v.length>=1&&v.length<=80&&!/[^A-Za-z0-9_-]/.test(v);
const roles=["Director","Developer","Inspector"];
const required=["policy","sandbox","model-smoke","adaptive-smoke","independent-regression"];
function exact(v,keys){if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k)))throw Error("invalid handoff schema")}
function immutable(v){if(v&&typeof v==="object"){for(const x of Object.values(v))immutable(x);Object.freeze(v)}return v}
// Trusted host only. GPT in the chat is a manual supervisor, not an API endpoint.
// This module cannot access repositories, execute commands, approve results or publish.
export function prepareChatHandoff({card,context}){
 exact(context,["project","branch","baseSha","registrySha","candidateSha"]);
 if(context.project!=="g-agents"||context.branch!=="feature/orchestrator-0.1"||![context.baseSha,context.registrySha,context.candidateSha].every(sha)||context.candidateSha===context.baseSha)throw Error("invalid experimental context");
 exact(card,["id","project","baseSha","registrySha","goal","paths","risk","checks"]);
 if(!id(card.id)||card.project!==context.project||card.baseSha!==context.baseSha||card.registrySha!==context.registrySha||typeof card.goal!=="string"||Buffer.byteLength(card.goal)>2000||card.risk!=="critical"||!Array.isArray(card.checks)||!required.every(c=>card.checks.includes(c)))throw Error("invalid experimental handoff");
 const task=createOrchestrator().act("Director","plan",structuredClone(card));
 return immutable({mode:"MANUAL_CHAT_SUPERVISION",task,context:structuredClone(context),roles:[...roles],limits:{paidCalls:0,attempts:2,modelRequests:6},authority:{repositoryWrite:false,merge:false,release:false}});
}
export function summarizeChatReturn({handoff,result}){
 // Only measured local experiment outcomes; not authenticated CI or release evidence.
 if(handoff?.mode!=="MANUAL_CHAT_SUPERVISION"||!id(handoff.task?.id)||!sha(handoff.context?.candidateSha))throw Error("invalid handoff");
 exact(result,["candidateSha","state","attempts","modelRequests"]);
 if(result.candidateSha!==handoff.context.candidateSha||!["EXPERIMENT_PASSED","EXPERIMENT_FAILED","BLOCKED"].includes(result.state)||!Number.isSafeInteger(result.attempts)||result.attempts<1||result.attempts>2||!Number.isSafeInteger(result.modelRequests)||result.modelRequests<0||result.modelRequests>3*result.attempts)throw Error("invalid experimental result");
 if(result.state==="EXPERIMENT_PASSED"&&result.modelRequests!==3*result.attempts)throw Error("incomplete successful experiment");
 return immutable({taskId:handoff.task.id,candidateSha:result.candidateSha,observation:result.state,attempts:result.attempts,modelRequests:result.modelRequests,next:result.state==="EXPERIMENT_PASSED"?"REQUEST_INDEPENDENT_REVIEW":"RETURN_TO_CHAT_SUPERVISOR",verified:false,releaseAllowed:false});
}
