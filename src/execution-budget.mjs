// Host-side experimental step budget; no model billing or process isolation.
export function createExecutionBudget({executor,maxSteps=12}){
 if(!executor||typeof executor.step!=="function"||!Number.isSafeInteger(maxSteps)||maxSteps<1||maxSteps>100)throw Error("invalid execution budget");
 let attempted=0,active=false,stopped=false;
 return Object.freeze({
  async step(id){
   if(stopped||attempted>=maxSteps)throw Error("execution budget exhausted or stopped");
   if(active)throw Error("execution already active");
   attempted++;active=true;
   try{return await executor.step(id)}finally{active=false}
  },
  stop(){stopped=true},
  status(){return Object.freeze({attempted,remaining:maxSteps-attempted,active,stopped})}
 });
}
