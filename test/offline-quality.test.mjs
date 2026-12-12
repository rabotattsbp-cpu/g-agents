import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluate,suite,grade,MANIFESTS} from '../scripts/offline-quality.mjs';
const model='qwen3:4b-instruct',manifest=MANIFESTS[model],candidateSha='a'.repeat(40);
const correct={A01:15,A02:'cartilage',G01:2,G02:-3,T01:80,T02:1,M01:40,M02:20,C01:0,C02:3,I01:'no',I02:'unverified'};
function fixture({text=JSON.stringify(correct),wrongModel=false,fail=false}={}){
 let calls=0,stops=0;
 return {async propose(role,task){calls++;assert.equal(role,'Developer');assert.ok(task.includes('A01:'));assert.ok(!task.includes(JSON.stringify(correct)));assert.ok(!task.includes('\n'));if(fail)throw Error('fixture');return {role,model:wrongModel?'wrong':model,kind:'untrusted-proposal',summary:text,generatedTokens:100,promptTokens:500}},status(){return {attempted:calls,generatedTokens:100,promptTokens:500}},stop(){stops++},get stops(){return stops}};
}
test('same suite and exact scoring through the existing Python scorer',()=>{assert.equal(suite().tasks,12);assert.equal(Object.values(grade(JSON.stringify(correct))).filter(Boolean).length,12);assert.equal(grade('{}'),null)});
test('one advisory call with no answer key and no output execution',async()=>{const runner=fixture();const r=await evaluate({runner,model,manifest,candidateSha});assert.equal(r.score,12);assert.equal(r.calls,1);assert.equal(runner.stops,1)});
test('wrong answers remain measured; malformed and transport failures remain unscored',async()=>{const wrong=await evaluate({runner:fixture({text:JSON.stringify({...correct,A01:99})}),model,manifest,candidateSha});assert.equal(wrong.score,11);for(const opts of [{text:'not JSON'},{wrongModel:true},{fail:true}]){const r=await evaluate({runner:fixture(opts),model,manifest,candidateSha});assert.equal(r.score,null);assert.notEqual(r.status,'scored')}});
test('rejects unpinned manifests before inference',async()=>{const runner=fixture();await assert.rejects(evaluate({runner,model,manifest:'b'.repeat(64),candidateSha}));assert.equal(runner.status().attempted,0)});
