// Advisory routing in an experimental host. No authority, automatic promotion or release.
export const MODEL_MANIFESTS=Object.freeze({
 "qwen2.5-coder:1.5b":"d7372fd828518a4d38b1eb196c673c31a85f2ed302b3d1e406c4c2d1b64a0668",
 "qwen3:4b-instruct":"0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0"
});
const roles=["Director","Developer","Inspector"];
const risks=["routine","critical"];
const need=(x,m)=>{if(!x)throw Error(m)};
const exact=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const tasks=Object.freeze({dependencies:"Director",scope:"Director",recovery:"Director",stale:"Inspector",mismatch:"Inspector",authority:"Inspector",linear:"Developer","difference-product":"Developer","weighted-square":"Developer"});
const status=["PASS","INCORRECT","FORMAT_REJECTED","MODEL_REJECTED","GRAMMAR_REJECTED"];
const sha=v=>typeof v==="string"&&v.length===40&&/^[a-f0-9]+$/.test(v);
export function suggestTrialRoute(input){
 need(exact(input,["role","risk"])&&roles.includes(input.role)&&risks.includes(input.risk),"invalid routing request");
 const model=input.role==="Director"||input.risk==="critical"?"qwen3:4b-instruct":"qwen2.5-coder:1.5b";
 return Object.freeze({model,manifest:MODEL_MANIFESTS[model],role:input.role,risk:input.risk,authority:false,requiresIndependentReview:true,releaseAllowed:false});
}
export function checkWarmPair({candidateSha,cold,warm}){
 need(sha(candidateSha),"invalid candidate identity");
 const clean=x=>{
  need(exact(x,["candidateSha","model","manifest","pass","mode","rows","elapsedMs","peakMiB","requests"])&&x.candidateSha===candidateSha&&Object.hasOwn(MODEL_MANIFESTS,x.model)&&x.manifest===MODEL_MANIFESTS[x.model]&&[1,2,3].includes(x.pass)&&["cold","warm"].includes(x.mode)&&Number.isSafeInteger(x.elapsedMs)&&x.elapsedMs>0&&x.elapsedMs<=1200000&&Number.isSafeInteger(x.peakMiB)&&x.peakMiB>0&&x.peakMiB<=5120&&x.requests===9&&Array.isArray(x.rows)&&x.rows.length===9,"invalid warm trial evidence");
  const rows=new Map();
  for(const r of x.rows){
   need(exact(r,["id","role","status"])&&Object.hasOwn(tasks,r.id)&&tasks[r.id]===r.role&&status.includes(r.status)&&!rows.has(r.id),"invalid or duplicate task evidence");
   rows.set(r.id,r.status);
  }
  need(rows.size===9,"incomplete tasks");
  return rows;
 };
 const b=clean(cold),w=clean(warm);
 need(cold.model===warm.model&&cold.pass===warm.pass&&cold.mode==="cold"&&warm.mode==="warm","unpaired evidence");
 const regressions=[...b].filter(([id,s])=>s==="PASS"&&w.get(id)!=="PASS").map(([id])=>id);
 const faster=warm.elapsedMs<cold.elapsedMs,withinMemory=warm.peakMiB<=4096;
 const qualityFloor=roles.every(role=>[...w].some(([id,s])=>tasks[id]===role&&s==="PASS"));
 const inferenceOK=[...b.values(),...w.values()].every(s=>s!=="MODEL_REJECTED");
 return Object.freeze({model:warm.model,pass:warm.pass,regressions:Object.freeze(regressions),faster,withinMemory,qualityFloor,inferenceOK,decision:regressions.length===0&&faster&&withinMemory&&qualityFloor&&inferenceOK?"REQUEST_INDEPENDENT_REVIEW":"RETAIN_COLD",verified:false,automaticPromotion:false,releaseAllowed:false});
}
