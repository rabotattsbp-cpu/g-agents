// One real anonymous synthetic test, no provider credentials, no retries.
import {startRouter} from './neural-router-process.mjs';
import {createRouterAdviser,FIXTURES,verifyLiveEvidence} from '../src/neural-router-bridge.mjs';
if(process.argv.length!==3||process.argv[2]!=='--anonymous-live')throw Error('explicit anonymous live mode required');
const s=await startRouter('anonymous-live');
try{
 const a=createRouterAdviser({enabled:true,token:s.token,port:s.port,timeoutMs:40000});
 const start=performance.now();const result=await a.advise(FIXTURES[0]);
 const correct=result?.text.trim()==='24';
 const response=await fetch(`http://127.0.0.1:${s.port}/v1/status`,{headers:{Authorization:'Bearer '+s.token},redirect:'error',signal:AbortSignal.timeout(3000)});
 const status=response.ok?await response.json():null;const ovh=status?.providers?.ovh_anonymous;
 const evidenceVerified=verifyLiveEvidence(status,result,a.status());
 console.log(JSON.stringify({kind:'anonymous_live',status:a.status().state,correct,evidenceVerified,model:result?.model??null,usageTokens:result?.usageTokens??null,elapsedMs:Math.round(performance.now()-start),accountedRequests:ovh?.minute?.requests??null,blockReason:ovh?.block_reason??null,retryAfterSeconds:ovh?.retry_after_seconds??null,authenticatedProvidersEnabled:status?Object.entries(status.providers).filter(([name,p])=>name!=='ovh_anonymous'&&p.enabled).length:null}));
 if(!evidenceVerified)process.exitCode=2;
}finally{await s.close()}
