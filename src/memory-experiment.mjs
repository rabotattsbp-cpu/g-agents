import {runAdaptiveExperiment} from "./adaptive-experiment.mjs";
// The memory writer is trusted host code, not an agent tool.
export async function runRememberedExperiment({memory,id,candidateSha,runner,sandbox,onAttempt=()=>{}}){
 if(!memory||typeof memory.begin!=="function"||typeof memory.recover!=="function"||typeof runner?.status!=="function"||typeof onAttempt!=="function")throw Error("missing memory adapters");
 const status=runner.status();
 if(status.attempted!==0||status.stopped||status.active)throw Error("fresh runner required");
 const session=memory.begin(id,{candidateSha,models:status.models,task:"synthetic-addition-v1"});
 // Reserve the identity before any model calls. Never silently resume an interrupted budget.
 const result=await runAdaptiveExperiment({runner,sandbox,onAttempt:event=>{session.attempt(event);onAttempt(event)}});
 session.finish(result.state);
 return Object.freeze({result,recovered:memory.recover(id)});
}
