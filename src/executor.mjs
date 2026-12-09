// Local proposal executor, not a model service or permission boundary.
// Handlers must be trusted, read-only proposal producers. No automatic retries or release.
export function createExecutor({journal,develop,inspect,verify}){
 if(!journal||typeof journal.get!=="function"||typeof journal.act!=="function")throw Error("journal required");
 let active=false;
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const fields=(v,keys)=>{if(!v||typeof v!=="object")throw Error("invalid proposal");return Object.fromEntries(keys.filter(k=>Object.hasOwn(v,k)).map(k=>[k,v[k]]))};
 async function step(id){
  if(active)throw Error("executor busy");
  active=true;
  try{
   const task=journal.get(id),identity={id:task.id,baseSha:task.baseSha};
   const fresh=()=>{if(!same(journal.get(id),task))throw Error("task changed during execution")};
   if(task.state==="PLANNED")return journal.act("Developer","start",identity);
   if(task.state==="IN_PROGRESS"){
    if(typeof develop!=="function")throw Error("developer adapter unavailable");
    const proposal=fields(await develop(structuredClone(task)),["headSha","pr","changedPaths"]);
    fresh();return journal.act("Developer","submit",{...proposal,...identity});
   }
   if(task.state==="REVIEW"){
    if(typeof inspect!=="function")throw Error("inspector adapter unavailable");
    const proposed=fields(await inspect(structuredClone(task)),["verdict","reason"]);
    const binding={...identity,headSha:task.headSha};
    if(proposed.verdict==="PASS"){
     if(typeof verify!=="function"){fresh();return journal.act("Inspector","review",{...binding,verdict:"BLOCKED",reason:"trusted verifier unavailable"})}
     // The inspector proposal cannot supply its own evidence or override task identity.
     const checked=fields(await verify(structuredClone(task)),["evidence","independent","compatibility","stress"]);
     fresh();return journal.act("Inspector","review",{...checked,...binding,verdict:"PASS"});
    }
    fresh();return journal.act("Inspector","review",{...proposed,...binding});
   }
   return task;
  }finally{active=false}
 }
 return Object.freeze({step,isBusy:()=>active});
}
