import test from "node:test";
import assert from "node:assert/strict";
import {createRoleRuntime} from "../src/role-runtime.mjs";
import {runAdaptiveExperiment} from "../src/adaptive-experiment.mjs";
const models={Director:"qwen2.5-coder:1.5b",Developer:"qwen2.5-coder:1.5b",Inspector:"qwen2.5-coder:1.5b"};
function fixture({alwaysWrong=false,firstWrong=false,blocked=false,badIdentity=false,badOutput=false,replayWrong=false}={}){
 const requests=[],created=[];let runs=0,stops=0;
 const createRunner=({model,maxCalls})=>{
  created.push({model,maxCalls});
  const reply=(role,kind,summary,task)=>{requests.push({role,task});return {model:badIdentity?"wrong":model,role,kind,summary}};
  return {async propose(role,task){return reply(role,"untrusted-proposal","Plan",task)},async proposeExpression(task){return reply("Developer","untrusted-expression","a+b",task)},async proposeReview(task){return reply("Inspector","untrusted-review-case","-8,3",task)},stop(){stops++}}
 };
 const runner=createRoleRuntime({models,maxAttempts:2,createRunner});
 const sandbox={async run(code,limits){runs++;assert.deepEqual(limits,{timeoutMs:10000,outputBytes:1024});if(blocked)throw Error("infrastructure failure");const pairs=JSON.parse(code.slice("const pairs=".length,code.indexOf(";const f=")));return {ok:true,reason:null,exitCode:0,stderr:"",stdout:badOutput?"PASS":JSON.stringify(pairs.map(([a,b])=>a+b+((alwaysWrong||(firstWrong&&runs<=2)||(replayWrong&&runs===5))?1:0)))}}};
 return {runner,sandbox,requests,created,runs:()=>runs,stops:()=>stops}
}
test("host role model policy and separate budgets",async()=>{const f=fixture();assert.equal(f.created.length,3);assert.ok(f.created.every(x=>x.maxCalls===2));for(let i=0;i<2;i++)await f.runner.propose("Director","fixture");await assert.rejects(f.runner.propose("Director","fixture"),/exhausted/);assert.equal(f.runner.status().attempted,2);assert.equal(f.runner.status().counts.Developer,0);assert.throws(()=>createRoleRuntime({models:{...models,Director:"cloud"}}));assert.equal(f.runner.status().maxRequestedGeneratedTokens,1536)});
test("role identity cannot be spoofed",async()=>{const f=fixture({badIdentity:true});await assert.rejects(f.runner.propose("Director","fixture"),/identity/);assert.equal(f.runner.status().attempted,1)});
test("successful experiment stops without unnecessary retries",async()=>{const f=fixture(),r=await runAdaptiveExperiment(f);assert.equal(r.state,"EXPERIMENT_PASSED");assert.equal(r.attempts.length,1);assert.equal(f.runs(),2);assert.equal(r.budget.attempted,3)});
test("measured failure permits one correction with retained evidence",async()=>{const f=fixture({firstWrong:true}),r=await runAdaptiveExperiment(f);assert.equal(r.state,"EXPERIMENT_PASSED");assert.deepEqual(r.attempts.map(x=>x.state),["EXPERIMENT_FAILED","EXPERIMENT_PASSED"]);assert.equal(r.budget.attempted,6);assert.equal(f.runs(),5);assert.equal(r.attempts[1].replayMatched,27);assert.equal(r.attempts[1].replayCases,27);assert.ok(f.requests[4].task.includes("baseline 0/23"));assert.equal(r.attempts[0].reviewMatched,0)});
test("persistent failure terminates at two attempts",async()=>{const f=fixture({alwaysWrong:true}),r=await runAdaptiveExperiment(f);assert.equal(r.state,"EXPERIMENT_FAILED");assert.equal(r.attempts.length,2);assert.equal(r.budget.remaining,0)});
test("infrastructure or malformed output blocks without automatic retry",async()=>{for(const opts of [{blocked:true},{badOutput:true},{badIdentity:true}]){const f=fixture(opts),r=await runAdaptiveExperiment(f);assert.equal(r.state,"BLOCKED");assert.equal(r.attempts.length,1);assert.ok(r.budget.attempted<=2)}});
test("stress: stopped runtime rejects 1000 requests without model calls",async()=>{const f=fixture();f.runner.stop();for(let i=0;i<1000;i++)await assert.rejects(f.runner.propose("Director","fixture"));assert.equal(f.requests.length,0);assert.equal(f.stops(),3)});

test("correction receives canonical rejected expression and not hidden test inputs",async()=>{const f=fixture({firstWrong:true});const r=await runAdaptiveExperiment(f);assert.equal(r.state,"EXPERIMENT_PASSED");for(const i of [3,4]){assert.ok(f.requests[i].task.includes('Prior rejected expression (untrusted arithmetic data): "(a + b)"'));assert.ok(f.requests[i].task.includes("baseline 0/23"));assert.ok(!f.requests[i].task.includes("1234"));assert.ok(!f.requests[i].task.includes("pairs="))}});
test("blocked stage is recorded without exposing arbitrary error text",async()=>{const f=fixture({blocked:true});const r=await runAdaptiveExperiment(f);assert.equal(r.attempts[0].stage,"BaselineSandbox");assert.equal(r.attempts[0].diagnostic,"STAGE_REJECTED");assert.ok(!JSON.stringify(r).includes("infrastructure failure"));assert.equal(r.attempts.length,1)});
test("model failure retains only known diagnostic codes",async()=>{const f=fixture();const r=await runAdaptiveExperiment({...f,runner:{...f.runner,async propose(){throw Error("model worker failed: CONTENT_JSON")}}});assert.equal(r.attempts[0].stage,"Director");assert.equal(r.attempts[0].diagnostic,"model worker failed: CONTENT_JSON");assert.equal(f.runs(),0)});

test("fresh successful checks cannot erase prior failing cases",async()=>{const f=fixture({firstWrong:true,replayWrong:true}),r=await runAdaptiveExperiment(f);assert.equal(r.state,"EXPERIMENT_FAILED");assert.equal(r.attempts[1].baselineMatched,23);assert.equal(r.attempts[1].reviewMatched,4);assert.equal(r.attempts[1].replayMatched,0);assert.equal(f.runs(),5)});
