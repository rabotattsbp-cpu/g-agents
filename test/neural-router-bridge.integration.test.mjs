import test from 'node:test';
import assert from 'node:assert/strict';
import {startRouter} from '../scripts/neural-router-process.mjs';
import {createRouterAdviser,FIXTURES} from '../src/neural-router-bridge.mjs';
test('Node bridge -> actual Python AI-03 HTTP server -> real router with synthetic provider transport',async t=>{
 const s=await startRouter();t.after(s.close);
 const a=createRouterAdviser({enabled:true,token:s.token,port:s.port});
 const result=await a.advise(FIXTURES[0]);
 assert.deepEqual(result,{text:'24',model:'Qwen3.8-27B',usageTokens:50,kind:'untrusted-advice'});
 assert.equal(a.status().state,'received');assert.equal(await a.advise(FIXTURES[0]),null);
 const b=createRouterAdviser({enabled:true,token:s.token,port:s.port}); // shared Python quota
 assert.equal(await b.advise(FIXTURES[0]),null);assert.equal(b.status().state,'blocked');
});
