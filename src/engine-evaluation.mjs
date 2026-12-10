// Compare measured role scores only; this gate cannot authenticate supplied CI evidence.
const roles=["Director","Developer","Inspector"];
const sha=v=>typeof v==="string"&&v.length===40&&/^[a-f0-9]+$/.test(v);
const exact=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===k.length&&k.every(x=>Object.hasOwn(v,x));
const need=(x,m)=>{if(!x)throw Error(m)};
const ids=new Set(["qwen2.5-coder:0.5b","qwen2.5-coder:1.5b","qwen3:4b-instruct"]);
const bounded=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
export function evaluateModelCandidate({candidateSha,baseline,candidate}){
 need(sha(candidateSha),"invalid candidate identity");
 const clean=x=>{
  need(exact(x,["model","manifest","candidateSha","passes"])&&ids.has(x.model)&&typeof x.manifest==="string"&&/^[a-f0-9]{64}$/.test(x.manifest)&&x.manifest.length===64&&x.candidateSha===candidateSha&&Array.isArray(x.passes)&&x.passes.length===3,"invalid benchmark evidence");
  const totals=Object.fromEntries(roles.map(r=>[r,0]));
  for(let i=0;i<3;i++){
   const p=x.passes[i];need(exact(p,["pass","roles","elapsedMs","peakMiB","requests"])&&p.pass===i+1&&exact(p.roles,roles)&&p.requests===9&&bounded(p.elapsedMs,1,1200000)&&bounded(p.peakMiB,1,8192),"invalid benchmark pass");
   for(const role of roles){need(bounded(p.roles[role],0,3),"invalid role score");totals[role]+=p.roles[role]}
  }
  return totals;
 };
 const b=clean(baseline),c=clean(candidate);
 need(baseline.model!==candidate.model&&baseline.manifest!==candidate.manifest,"distinct models required");
 const delta=Object.freeze(Object.fromEntries(roles.map(r=>[r,c[r]-b[r]])));
 const regressed=roles.some(r=>candidate.passes.some((p,i)=>p.roles[r]<baseline.passes[i].roles[r]));
 const exceeds=candidate.passes.some(p=>p.peakMiB>4096);
 return Object.freeze({candidateSha,delta,regressed,exceeds,decision:!regressed&&!exceeds&&roles.some(r=>delta[r]>0)?"REQUEST_INDEPENDENT_REVIEW":"RETAIN_BASELINE",verified:false,automaticPromotion:false,releaseAllowed:false});
}
