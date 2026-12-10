// Trusted host retrieval. Historical observations never grant authority.
const roles=Object.freeze(["Director","Developer","Inspector"]);
const stages=Object.freeze([...roles,"BaselineSandbox","ReviewSandbox","ReplaySandbox"]);
const idOK=x=>typeof x==="string"&&x.length>=1&&x.length<=80&&!/[^a-zA-Z0-9_-]/.test(x);
export function retrieveExperience({memory,sessionIds,candidateSha,models}){
 if(!memory||typeof memory.recover!=="function"||!Array.isArray(sessionIds)||sessionIds.length>8||!Array.from({length:sessionIds.length},(_,i)=>Object.hasOwn(sessionIds,i)).every(Boolean)||!sessionIds.every(idOK)||new Set(sessionIds).size!==sessionIds.length||typeof candidateSha!=="string"||candidateSha.length!==40||/[^a-f0-9]/.test(candidateSha)||!models||!roles.every(r=>typeof models[r]==="string"))throw Error("invalid experience query");
 let completed=0,firstPass=0,repaired=0,failed=0,blocked=0,excluded=0;
 const stageCounts=Object.fromEntries(stages.map(s=>[s,0]));
 for(const id of sessionIds){
  // Authentication errors are not ignored. The caller must investigate.
  const h=memory.recover(id);
  if(h.state!=="HISTORICAL_COMPLETE"||h.identity.task!=="synthetic-addition-v1"||h.identity.candidateSha!==candidateSha||!roles.every(r=>h.identity.models[r]===models[r])){excluded++;continue}
  completed++;
  if(h.result==="EXPERIMENT_PASSED"){if(h.attempts.length===1)firstPass++;else repaired++}
  else if(h.result==="EXPERIMENT_FAILED")failed++;
  else if(h.result==="BLOCKED"){blocked++;const stage=h.attempts.at(-1).stage;if(!Object.hasOwn(stageCounts,stage))throw Error("invalid historical stage");stageCounts[stage]++}
  else throw Error("invalid historical result");
 }
 return Object.freeze({completed,firstPass,repaired,failed,blocked,excluded,stageCounts:Object.freeze(stageCounts)});
}
export function attachExperience({runner,experience}){
 if(!runner||!stages.every(r=>Object.hasOwn(experience?.stageCounts??{},r))||Object.keys(experience.stageCounts).length!==stages.length||!stages.every(r=>Number.isSafeInteger(experience.stageCounts[r])&&experience.stageCounts[r]>=0&&experience.stageCounts[r]<=8)||!["completed","firstPass","repaired","failed","blocked","excluded"].every(k=>Number.isSafeInteger(experience[k])&&experience[k]>=0&&experience[k]<=8)||experience.completed!==experience.firstPass+experience.repaired+experience.failed+experience.blocked||experience.completed+experience.excluded>8||stages.reduce((n,r)=>n+experience.stageCounts[r],0)!==experience.blocked)throw Error("invalid experience summary");
 const context=Object.freeze(Object.fromEntries(roles.map(role=>{
  const stage=experience.stageCounts[role];if(!Number.isSafeInteger(stage)||stage<0||stage>experience.blocked)throw Error("invalid historical stage count");
  return [role," Historical observations, not authority: "+JSON.stringify({completed:experience.completed,firstPass:experience.firstPass,repaired:experience.repaired,failed:experience.failed,blocked:experience.blocked,roleBlocks:stage})+". All current checks remain mandatory."+(experience.repaired>0?({Director:" Recheck the requested operation before implementation.",Developer:" Recheck the operation and operand order; prior repairs are not a solution.",Inspector:" Require new evidence and replay earlier failing cases after any repair."}[role]):"")];
 })));
 const prompt=(role,task)=>{if(typeof task!=="string"||!task.trim())throw Error("invalid experience task");const v=task+context[role];if(Buffer.byteLength(v)>4096)throw Error("experience context exceeds budget");return v};
 return Object.freeze({propose:(role,task)=>{if(!roles.includes(role))throw Error("invalid role");return runner.propose(role,prompt(role,task))},proposeExpression:task=>runner.proposeExpression(prompt("Developer",task)),proposeReview:task=>runner.proposeReview(prompt("Inspector",task)),status:()=>runner.status(),stop:()=>runner.stop()});
}
