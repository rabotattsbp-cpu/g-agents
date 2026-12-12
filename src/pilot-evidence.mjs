// Typed trusted-host evidence only. Not a new database or an execution grant.
const need=(v,m)=>{if(!v)throw Error(m)};
const exact=(v,ks)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const hex=(v,n)=>typeof v==="string"&&v.length===n&&/^[a-f0-9]+$/.test(v);
const positive=v=>Number.isSafeInteger(v)&&v>0;
const tasks=["mapping","time_search","combined"];
const roles=["developer_text","developer_time","developer_integration","inspector"];
const counts=[[11,2188],[14,382],[11,573]];
const identityKeys=["pilotSha","appSha","registrySha","modelManifest","runId","runAttempt"];
export function cleanPilotIdentity(v){
 need(exact(v,identityKeys)&&hex(v.pilotSha,40)&&hex(v.appSha,40)&&hex(v.registrySha,40)&&hex(v.modelManifest,64)&&positive(v.runId)&&positive(v.runAttempt),"invalid pilot identity");
 return Object.fromEntries(identityKeys.map(k=>[k,v[k]]));
}
function receipt(r,i){
 const [checks,review_checks]=counts[i];
 const expected={task:tasks[i],actor:roles[i],reviewer:"inspector",checks,review_checks,original_unchanged:true,archive_unchanged:true};
 need(exact(r,[...Object.keys(expected),"proposal_sha256","candidate_sha256"])&&Object.entries(expected).every(([k,v])=>r[k]===v)&&hex(r.proposal_sha256,64)&&hex(r.candidate_sha256,64),"invalid pilot receipt");
 return {...expected,proposal_sha256:r.proposal_sha256,candidate_sha256:r.candidate_sha256};
}
export function cleanPilotEvidence(v){
 need(exact(v,["identity","receipts","authority","releaseAllowed"])&&v.authority===false&&v.releaseAllowed===false&&Array.isArray(v.receipts)&&v.receipts.length===3&&tasks.every((_,i)=>Object.hasOwn(v.receipts,i)),"complete pilot evidence required");
 return {identity:cleanPilotIdentity(v.identity),receipts:v.receipts.map(receipt),authority:false,releaseAllowed:false};
}
// Recipient is supplied by the trusted host, not by model text. Exact run scope.
// Specialists receive one another's reviewed facts, integrator receives its
// two dependencies, inspector can inspect all three. No raw patch/prompt.
export function pilotView(records,input){
 need(exact(input,["identity","recipient"])&&roles.includes(input.recipient),"invalid pilot knowledge request");
 const identity=cleanPilotIdentity(input.identity);
 const found=records.find(r=>JSON.stringify(r.evidence.identity)===JSON.stringify(identity));
 const visible=input.recipient==="inspector"?tasks:input.recipient==="developer_integration"?tasks.slice(0,2):input.recipient==="developer_text"?["time_search"]:["mapping"];
 return {identity,recipient:input.recipient,results:found?found.evidence.receipts.filter(r=>visible.includes(r.task)):[],authority:false,releaseAllowed:false,historical:true};
}
