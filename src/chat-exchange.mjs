import {createHash,randomUUID} from "node:crypto";
import {isProxy} from "node:util/types";
import {prepareChatHandoff,summarizeChatReturn} from "./chat-supervisor.mjs";

const exact=(v,keys)=>{if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k)))throw Error("invalid exchange schema")};
const safeText=(v,max)=>typeof v==="string"&&v.trim().length>0&&Buffer.byteLength(v)<=max&&v.isWellFormed()&&!/[\x00-\x1f\x7f-\x9f\u2028\u2029\p{Cf}]/u.test(v);
function frozen(v){if(v&&typeof v==="object"){for(const x of Object.values(v))frozen(x);Object.freeze(v)}return v}
const copy=v=>frozen(structuredClone(v));

// Snapshot JSON-compatible data before reading any fields. No getters, proxies,
// sparse arrays, custom prototypes, hidden fields, symbols or cyclic objects.
function snapshot(input){
 let nodes=0,bytes=0;
 const fail=()=>{throw Error("invalid bounded exchange data")};
 function visit(v,depth){
  if(++nodes>512||depth>8)fail();
  if(v===null||typeof v==="boolean")return v;
  if(typeof v==="number"){if(!Number.isSafeInteger(v))fail();return v}
  if(typeof v==="string"){bytes+=Buffer.byteLength(v);if(bytes>32768||!v.isWellFormed())fail();return v}
  if(typeof v!=="object"||isProxy(v))fail();
  const proto=Object.getPrototypeOf(v);
  if(Array.isArray(v)){
   if(proto!==Array.prototype||v.length>100||Reflect.ownKeys(v).length!==v.length+1)fail();
   const out=[];
   for(let i=0;i<v.length;i++){const d=Object.getOwnPropertyDescriptor(v,String(i));if(!d||!d.enumerable||!Object.hasOwn(d,"value"))fail();out.push(visit(d.value,depth+1))}
   return out;
  }
  if(proto!==Object.prototype&&proto!==null)fail();
  const keys=Reflect.ownKeys(v);if(keys.length>16)fail();
  const out=Object.create(null);
  for(const key of keys){
   if(typeof key!=="string"||key.length>80||["__proto__","constructor","prototype"].includes(key))fail();
   const d=Object.getOwnPropertyDescriptor(v,key);
   if(!d||!d.enumerable||!Object.hasOwn(d,"value"))fail();
   out[key]=visit(d.value,depth+1);
  }
  return out;
 }
 return visit(input,0);
}
const contextKeys=["project","branch","baseSha","registrySha","candidateSha"];

// Trusted host only. Protocol 1 remains compatible; protocol 2 additionally
// requires a synchronous trusted context reader and binds results to the plan.
// The reader is not a GitHub integration or an authentication mechanism.
export function createManualChatExchange({card,context,protocol=1,readCurrentContext}){
 if(![1,2].includes(protocol)||(protocol===2?typeof readCurrentContext!=="function":readCurrentContext!==undefined))throw Error("invalid exchange protocol");
 const handoff=prepareChatHandoff({card:snapshot(card),context:snapshot(context)});
 const request=copy({schema:protocol,requestId:randomUUID(),taskId:handoff.task.id,
  context:handoff.context,goal:handoff.task.goal,paths:handoff.task.paths,
  checks:handoff.task.checks,risk:handoff.task.risk,limits:handoff.limits,
  mode:"MANUAL_CHAT_SUPERVISION",authority:handoff.authority});
 let state="AWAITING_CHAT",plan=null,observation=null,checking=false;
 const requireState=s=>{if(checking||state!==s)throw Error("invalid exchange state")};
 function assertCurrent(){
  if(protocol===1)return;
  checking=true;
  try{
   const current=snapshot(readCurrentContext());exact(current,contextKeys);
   if(!contextKeys.every(k=>current[k]===request.context[k]))throw Error("stale context");
  }catch{
   state="CONTEXT_BLOCKED";plan=null;throw Error("current exchange context unavailable or stale");
  }finally{checking=false}
 }
 function bound(message){
  if(message.schema!==protocol||message.requestId!==request.requestId||message.taskId!==request.taskId||
   message.candidateSha!==request.context.candidateSha||message.baseSha!==request.context.baseSha||
   message.registrySha!==request.context.registrySha)throw Error("stale or foreign exchange");
 }
 const binding=["schema","requestId","taskId","candidateSha","baseSha","registrySha"];
 function acceptPlan(input){
  requireState("AWAITING_CHAT");
  const response=snapshot(input);exact(response,[...binding,"steps"]);bound(response);
  if(!Array.isArray(response.steps)||response.steps.length<1||response.steps.length>12)throw Error("invalid plan length");
  for(const s of response.steps){
   exact(s,["path","action","summary"]);
   if(!request.paths.includes(s.path)||!["inspect","edit","test"].includes(s.action)||!safeText(s.summary,500))throw Error("invalid plan step");
  }
  assertCurrent();
  // Canonical field order, explicit domain separation. Digest is a binding, not a signature.
  const digest=protocol===2?{planDigest:createHash("sha256").update(JSON.stringify(["G_CHAT_EXCHANGE_V2",request.requestId,request.taskId,contextKeys.map(k=>request.context[k]),response.steps.map(s=>[s.path,s.action,s.summary])])).digest("hex")}:{};
  plan=copy({steps:response.steps,...digest,verified:false,executionAllowed:false,releaseAllowed:false});
  state="PLAN_REVIEW_REQUIRED";return plan;
 }
 function recordObservation(input){
  requireState("PLAN_REVIEW_REQUIRED");
  const message=snapshot(input);
  exact(message,[...binding,"state","attempts","modelRequests",...(protocol===2?["planDigest"]:[])]);bound(message);
  if(protocol===2&&message.planDigest!==plan.planDigest)throw Error("stale or foreign plan");
  const result=summarizeChatReturn({handoff,result:{candidateSha:message.candidateSha,state:message.state,attempts:message.attempts,modelRequests:message.modelRequests}});
  assertCurrent();
  observation=protocol===2?copy({...result,planDigest:plan.planDigest}):result;
  state=observation.next;return observation;
 }
 function cancel(){
  if(checking||!["AWAITING_CHAT","PLAN_REVIEW_REQUIRED"].includes(state))throw Error("invalid exchange state");
  state="CANCELLED";plan=null;
 }
 assertCurrent();
 return Object.freeze({request:()=>request,acceptPlan,recordObservation,cancel,status:()=>copy({state,requestId:request.requestId,plan,observation,verified:false,executionAllowed:false,releaseAllowed:false})});
}
