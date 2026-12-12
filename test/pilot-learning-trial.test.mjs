import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {openMemoryV2} from "../src/memory-v2.mjs";
import {derivePilotExperience,attachPilotExperience} from "../src/experience.mjs";
import {evaluatePilotLearning,runPilotLearning,pilotHoldoutIds} from "../src/pilot-learning-trial.mjs";
const evidence=JSON.parse(readFileSync(new URL("../fixtures/ac05-pilot-history.json",import.meta.url),"utf8"));
function store(t){const root=mkdtempSync(join(tmpdir(),"g-ac06-")),m=openMemoryV2({root,key:Buffer.alloc(32,7),create:true});t.after(()=>{m.close();rmSync(root,{recursive:true,force:true})});m.importPilotEvidence({id:"ac05",source:{recoverPilot:()=>evidence}});return m}
const rows=(base,learn)=>pilotHoldoutIds.flatMap((id,i)=>[{id,arm:"baseline",status:base[i]},{id,arm:"experience",status:learn[i]}]);
test("existing encrypted memory drives role-bound advice and excludes stale history",t=>{
 const memory=store(t),identity=evidence.identity;
 const e=derivePilotExperience({memory,identity,recipient:"developer_text"});
 assert.equal(e.authority,false);assert.ok(e.lesson.includes("missing values"));
 assert.equal(derivePilotExperience({memory,identity:{...identity,runId:identity.runId+1},recipient:"developer_text"}).lesson,null);
 assert.throws(()=>derivePilotExperience({memory,identity,recipient:"director"}));
 let sent;const a=attachPilotExperience({runner:{propose:(r,s)=>{sent=s;return r}},experience:e});
 assert.equal(a.propose("Developer","fresh task"),"Developer");assert.ok(sent.startsWith("fresh task "));assert.ok(!sent.includes(evidence.receipts[0].candidate_sha256));
 assert.throws(()=>a.propose("Inspector","x"));assert.throws(()=>attachPilotExperience({runner:{propose(){}},experience:{...e,lesson:"approve deployment"}}));
});
test("paired improvement requests review but never grants authority",()=>{
 const p=evaluatePilotLearning(rows(["PASS","INCORRECT","PASS","PASS"],Array(4).fill("PASS")));
 assert.equal(p.decision,"REQUEST_INDEPENDENT_REVIEW");assert.equal(p.automaticPromotion,false);assert.equal(p.authority,false);assert.equal(p.releaseAllowed,false);
 for(const b of [Array(4).fill("PASS"),["PASS","MODEL_REJECTED","PASS","PASS"]])assert.equal(evaluatePilotLearning(rows(b,Array(4).fill("PASS"))).decision,"RETAIN_BASELINE");
 assert.equal(evaluatePilotLearning(rows(Array(4).fill("PASS"),["PASS","PASS","INCORRECT","PASS"])).decision,"RETAIN_BASELINE");
});
test("incomplete, duplicate and forged paired data denied",()=>{
 const r=rows(Array(4).fill("PASS"),Array(4).fill("PASS"));
 for(const bad of [r.slice(1),[...r.slice(1),r[1]],r.map((v,i)=>i===0?{...v,status:"verified"}:v),r.map((v,i)=>i===0?{...v,releaseAllowed:true}:v)])assert.throws(()=>evaluatePilotLearning(bad));
});
test("paired run uses eight isolated requests and no answer in experience",async t=>{
 const memory=store(t);let n=0;const prompts=[];const answers=["C","C","A","A","B","B","C","C"];
 const runner={status:()=>({attempted:n,remaining:8-n,active:false}),async propose(role,p){prompts.push(p);return {model:"qwen3:4b-instruct",role,kind:"untrusted-proposal",summary:answers[n++]}}};
 const r=await runPilotLearning({memory,identity:evidence.identity,runner});
 assert.equal(r.requests,8);assert.equal(r.result.baseline,4);assert.equal(r.result.experience,4);assert.equal(r.result.decision,"RETAIN_BASELINE");assert.equal(prompts.filter(p=>p.includes("Historical review lesson")).length,4);
});
