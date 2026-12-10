import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {createLocalModelRunner} from "../src/model-runner.mjs";
async function fixture(t,mode="ok",model="smollm2:135m"){
 let requests=0;
 const server=createServer(async(req,res)=>{
  requests++;
  assert.equal(req.method,"POST");assert.equal(req.url,"/api/chat");
  let body="";for await(const b of req)body+=b;const v=JSON.parse(body);
  assert.equal(v.model,model);assert.equal(v.stream,false);assert.equal(v.tools,undefined);assert.equal(v.keep_alive,0);assert.equal(v.options.num_predict,96);
  if(["expression","expression-invalid"].includes(mode)){assert.ok(v.messages[0].content.includes("Generate only a JavaScript arithmetic expression"));assert.equal(v.format.properties.summary.pattern,"^[ab0-9+*/%() -]{1,128}$");}
  if(["review","review-invalid"].includes(mode)){assert.ok(v.messages[0].content.includes("Choose two signed integers"));assert.equal(v.format.properties.summary.pattern,"^-?[0-9]{1,6},-?[0-9]{1,6}$")}
  if(mode==="hang")return;
  if(mode==="redirect"){res.writeHead(302,{Location:"http://example.invalid/"});res.end();return}
  if(mode==="large"){res.end("x".repeat(70000));return}
  res.setHeader("Content-Type","application/json");
  res.end(JSON.stringify({model:mode==="wrong-model"?"smollm2:135m":v.model,done:true,message:{role:"assistant",content:mode==="invalid-json"?'{"summary":':JSON.stringify(mode==="extra"?{summary:"fixture",command:"run"}:{summary:mode==="expression"?"a+b":mode==="expression-invalid"?"return a+b;":mode==="review"?"-8,3":mode==="review-invalid"?"PASS":"fixture"}),...(mode==="tools"?{tool_calls:[{}]}:{})},done_reason:mode==="truncated"?"length":"stop",eval_count:mode==="tokens"?97:8,prompt_eval_count:40}));
 });
 await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));t.after(()=>{server.closeAllConnections();server.close()});
 return {port:server.address().port,count:()=>requests};
}
test("three role proposals use separate processes and account for tokens",async t=>{const f=await fixture(t);const r=createLocalModelRunner({port:f.port});for(const role of ["Director","Developer","Inspector"]){const p=await r.propose(role,"Synthetic task");assert.equal(p.role,role);assert.equal(p.kind,"untrusted-proposal");assert.equal(p.summary,"fixture")}assert.equal(r.status().generatedTokens,24);assert.equal(r.status().promptTokens,120);await assert.rejects(r.propose("Director","again"),/budget/);assert.equal(f.count(),3)});
test("reject malformed model output, tools, oversized response, excessive tokens and redirect",async t=>{for(const mode of ["extra","tools","large","tokens","redirect"]){const f=await fixture(t,mode);const r=createLocalModelRunner({port:f.port,maxCalls:1});await assert.rejects(r.propose("Director","fixture"));assert.equal(r.status().attempted,1);assert.equal(r.status().generatedTokens,0);assert.equal(r.status().active,false)}});
test("timeout and busy gate, no retries",async t=>{const f=await fixture(t,"hang");const r=createLocalModelRunner({port:f.port,timeoutMs:300});const p=r.propose("Director","fixture");await assert.rejects(r.propose("Developer","fixture"),/busy/);await assert.rejects(p);assert.equal(r.status().attempted,1);assert.equal(r.status().active,false)});
test("stop cancels child and blocks future steps",async t=>{const f=await fixture(t,"hang");const r=createLocalModelRunner({port:f.port});const p=r.propose("Inspector","fixture");r.stop();await assert.rejects(p);await assert.rejects(r.propose("Director","fixture"),/stopped/);assert.equal(r.status().stopped,true)});
test("stress: rejected roles and oversized prompts never send a request",async t=>{const f=await fixture(t);const r=createLocalModelRunner({port:f.port});for(let i=0;i<1000;i++)await assert.rejects(r.propose("unknown","fixture"));await assert.rejects(r.propose("Director","x".repeat(4097)));assert.equal(f.count(),0);assert.equal(r.status().attempted,0)});

test("Developer expression uses dedicated prompt and shares model call budget",async t=>{const f=await fixture(t,"expression");const r=createLocalModelRunner({port:f.port,maxCalls:1});const p=await r.proposeExpression("sum a and b");assert.equal(p.kind,"untrusted-expression");assert.equal(p.role,"Developer");assert.equal(p.summary,"a+b");await assert.rejects(r.propose("Inspector","fixture"),/budget/);assert.equal(f.count(),1)});

test("worker diagnostics expose only allowlisted failure codes",async t=>{const f=await fixture(t,"extra");const r=createLocalModelRunner({port:f.port,maxCalls:1});await assert.rejects(r.propose("Director","fixture"),/PROPOSAL_SCHEMA/);assert.equal(r.status().attempted,1)});

test("truncated output and invalid model JSON have distinct fail-closed codes",async t=>{for(const [mode,expected] of [["invalid-json","CONTENT_JSON"],["truncated","GENERATION_LIMIT"]]){const f=await fixture(t,mode);const r=createLocalModelRunner({port:f.port,maxCalls:1});await assert.rejects(r.propose("Director","fixture"),new RegExp(expected));assert.equal(r.status().generatedTokens,0)}});

test("Developer rejects forbidden characters even if server ignores output schema",async t=>{const f=await fixture(t,"expression-invalid");const r=createLocalModelRunner({port:f.port,maxCalls:1});await assert.rejects(r.proposeExpression("fixture"),/EXPRESSION_CHARSET/);assert.equal(r.status().attempted,1)});

test("Inspector structured review uses bounded format and the shared call budget",async t=>{const f=await fixture(t,"review");const r=createLocalModelRunner({port:f.port,maxCalls:1});const p=await r.proposeReview("choose a test");assert.equal(p.kind,"untrusted-review-case");assert.equal(p.role,"Inspector");assert.equal(p.summary,"-8,3");await assert.rejects(r.proposeExpression("fixture"),/budget/);assert.equal(f.count(),1)});
test("Inspector verdict or malformed case cannot pass structured review",async t=>{const f=await fixture(t,"review-invalid");const r=createLocalModelRunner({port:f.port,maxCalls:1});await assert.rejects(r.proposeReview("fixture"),/REVIEW_CASE/);assert.equal(r.status().attempted,1)});

test("candidate model selection is allowlisted and bound to actual response",async t=>{for(const model of ["smollm2:360m","qwen2.5-coder:0.5b","qwen2.5-coder:1.5b"]){const f=await fixture(t,"ok",model);const r=createLocalModelRunner({port:f.port,model,maxCalls:1});assert.equal((await r.propose("Director","fixture")).model,model)}const f=await fixture(t,"wrong-model","qwen2.5-coder:1.5b");await assert.rejects(createLocalModelRunner({port:f.port,model:"qwen2.5-coder:1.5b"}).propose("Director","fixture"),/RESPONSE_SCHEMA/);for(const model of ["cloud","http://example.invalid","qwen2.5-coder:latest"])assert.throws(()=>createLocalModelRunner({model}),/not allowed/)});
