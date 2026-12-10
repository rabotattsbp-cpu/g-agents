import test from "node:test";
import assert from "node:assert/strict";
import {createExecutor} from "../src/executor.mjs";
import {createOrchestrator} from "../src/orchestrator.mjs";
const baseSha="a".repeat(40),headSha="b".repeat(40),registrySha="c".repeat(40);
function fixture(){const j=createOrchestrator();j.act("Director","plan",{id:"T",project:"g-agents",baseSha,registrySha,goal:"fixture",paths:["x"],risk:"critical",checks:["test"]});return j}
const develop=async()=>({headSha,pr:1,changedPaths:["x"]});
const inspect=async()=>({verdict:"PASS",evidence:[{forged:true}]});
const verify=async()=>({evidence:[1,2,3].map(n=>({check:"test",headSha,result:"success",runId:String(n)})),independent:true,compatibility:true,stress:true});
test("explicit three-step execution with separate evidence provider",async()=>{const j=fixture(),e=createExecutor({journal:j,develop,inspect,verify});assert.equal((await e.step("T")).state,"IN_PROGRESS");assert.equal((await e.step("T")).state,"REVIEW");assert.equal((await e.step("T")).state,"VERIFIED");assert.equal((await e.step("T")).state,"VERIFIED");assert.equal(j.history().length,4)});
test("PASS proposal cannot bypass missing verifier",async()=>{const j=fixture(),e=createExecutor({journal:j,develop,inspect});await e.step("T");await e.step("T");assert.equal((await e.step("T")).state,"BLOCKED")});
test("bad evidence and adapter failure do not change journal",async()=>{const j=fixture(),e=createExecutor({journal:j,develop,inspect,verify:async()=>({evidence:[]})});await e.step("T");await e.step("T");await assert.rejects(e.step("T"));assert.equal(j.get("T").state,"REVIEW");assert.equal(e.isBusy(),false)});
test("concurrent executor calls rejected, changed task detected",async()=>{const j=fixture();let done;const e=createExecutor({journal:j,develop:()=>new Promise(r=>{done=r})});await e.step("T");const pending=e.step("T");await assert.rejects(e.step("T"),/busy/);j.act("Developer","submit",{id:"T",baseSha,headSha,pr:1,changedPaths:["x"]});done({headSha,pr:2,changedPaths:["x"]});await assert.rejects(pending,/changed/);assert.equal(j.get("T").pr,1)});
test("out of scope proposal rejected",async()=>{const j=fixture(),e=createExecutor({journal:j,develop:async()=>({headSha,pr:1,changedPaths:["other"]})});await e.step("T");await assert.rejects(e.step("T"));assert.equal(j.get("T").state,"IN_PROGRESS")});
