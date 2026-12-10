import {randomUUID} from "node:crypto";
import {prepareChatHandoff,summarizeChatReturn} from "./chat-supervisor.mjs";

const exact=(v,keys)=>{if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k)))throw Error("invalid exchange schema")};
const safeText=(v,max)=>typeof v==="string"&&v.trim().length>0&&Buffer.byteLength(v)<=max&&!/[\x00-\x1f\x7f]/.test(v);
function frozen(v){if(v&&typeof v==="object"){for(const x of Object.values(v))frozen(x);Object.freeze(v)}return v}
const copy=v=>frozen(structuredClone(v));

// In-memory, trusted-host session. Manual copy/paste only. No network, execution,
// repository writes or authentication of the claimed author. A nonce prevents
// accidental cross-session reuse, not malicious authorship.
export function createManualChatExchange({card,context}){
 const handoff=prepareChatHandoff({card,context});
 const request=copy({schema:1,requestId:randomUUID(),taskId:handoff.task.id,
  context:handoff.context,goal:handoff.task.goal,paths:handoff.task.paths,
  checks:handoff.task.checks,risk:handoff.task.risk,limits:handoff.limits,
  mode:"MANUAL_CHAT_SUPERVISION",authority:handoff.authority});
 let state="AWAITING_CHAT",plan=null,observation=null;
 const requireState=s=>{if(state!==s)throw Error("invalid exchange state")};
 function bound(message){
  if(message.schema!==1||message.requestId!==request.requestId||message.taskId!==request.taskId||
   message.candidateSha!==request.context.candidateSha||message.baseSha!==request.context.baseSha||
   message.registrySha!==request.context.registrySha)throw Error("stale or foreign exchange");
 }
 const binding=["schema","requestId","taskId","candidateSha","baseSha","registrySha"];
 function acceptPlan(response){
  requireState("AWAITING_CHAT");
  exact(response,[...binding,"steps"]);bound(response);
  if(!Array.isArray(response.steps)||response.steps.length<1||response.steps.length>12)throw Error("invalid plan length");
  for(const s of response.steps){
   exact(s,["path","action","summary"]);
   if(!request.paths.includes(s.path)||!["inspect","edit","test"].includes(s.action)||!safeText(s.summary,500))throw Error("invalid plan step");
  }
  // The text is untrusted advice, not a tool invocation or permission.
  plan=copy({steps:response.steps,verified:false,executionAllowed:false,releaseAllowed:false});
  state="PLAN_REVIEW_REQUIRED";return plan;
 }
 function recordObservation(message){
  requireState("PLAN_REVIEW_REQUIRED");
  exact(message,[...binding,"state","attempts","modelRequests"]);bound(message);
  observation=summarizeChatReturn({handoff,result:{candidateSha:message.candidateSha,state:message.state,attempts:message.attempts,modelRequests:message.modelRequests}});
  state=observation.next;return observation;
 }
 function cancel(){
  if(!["AWAITING_CHAT","PLAN_REVIEW_REQUIRED"].includes(state))throw Error("invalid exchange state");
  state="CANCELLED";plan=null;
 }
 return Object.freeze({request:()=>request,acceptPlan,recordObservation,cancel,status:()=>copy({state,requestId:request.requestId,plan,observation,verified:false,executionAllowed:false,releaseAllowed:false})});
}
