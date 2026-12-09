import test from "node:test";
import assert from "node:assert/strict";
import {createOrchestrator} from "../src/orchestrator.mjs";
import {director} from "../src/director.mjs";
import {developer} from "../src/developer.mjs";
import {inspector} from "../src/inspector.mjs";
const baseSha="a".repeat(40),headSha="b".repeat(40),registrySha="c".repeat(40);
function setup(risk="critical"){
 const engine=createOrchestrator(),d=director(engine),v=developer(engine),i=inspector(engine);
 const card={id:"T1",project:"g-agents",baseSha,registrySha,goal:"fixture",paths:["src/x.mjs"],risk,checks:["test","regression"]};
 return {engine,d,v,i,card}
}
function submitted(risk){
 const s=setup(risk);s.d.plan(s.card);s.v.start({id:"T1",baseSha});s.v.submit({id:"T1",baseSha,headSha,pr:1,changedPaths:["src/x.mjs"]});return s;
}
const evidence=Array.from({length:3},(_,n)=>["test","regression"].map(check=>({check,headSha,result:"success",runId:String(n+1)}))).flat();
const pass={id:"T1",baseSha,headSha,verdict:"PASS",evidence,independent:true,compatibility:true,stress:true};
test("valid handoff, no release capability",()=>{const {engine,i}=submitted();assert.equal(i.review(pass).state,"VERIFIED");assert.throws(()=>engine.act("Director","release",{id:"T1"}));assert.equal(engine.history().length,4)});
test("role and stale SHA fail closed",()=>{const {engine,i}=submitted();assert.throws(()=>engine.act("Developer","review",pass));assert.throws(()=>i.review({...pass,headSha:baseSha}));assert.equal(engine.get("T1").state,"REVIEW")});
test("critical gates reject missing, duplicate, stale and unsuccessful evidence",()=>{const {i}=submitted();for(const e of [[],evidence.slice(0,4),[...evidence,evidence[0]],evidence.map(x=>({...x,result:"skipped"})),evidence.map(x=>({...x,headSha:baseSha}))])assert.throws(()=>i.review({...pass,evidence:e}));for(const flag of ["independent","compatibility","stress"])assert.throws(()=>i.review({...pass,[flag]:false}));assert.equal(i.review(pass).state,"VERIFIED")});
test("fail and blocked paths, new SHA invalidates previous review",()=>{const {i,d,v}=submitted();assert.equal(i.review({...pass,verdict:"FAIL",reason:"failed"}).state,"IN_PROGRESS");const newSha="d".repeat(40);v.submit({id:"T1",baseSha,headSha:newSha,pr:1,changedPaths:["src/x.mjs"]});assert.throws(()=>i.review(pass));assert.equal(i.review({...pass,headSha:newSha,verdict:"BLOCKED",reason:"missing access"}).state,"BLOCKED");assert.equal(d.reopen({id:"T1",baseSha,reason:"access restored"}).state,"IN_PROGRESS")});
test("scope and paths enforced",()=>{const {d,v,card}=setup();for(const path of ["../x","/x",".git/config",".env",".github/workflows/x.yml","src/*"])assert.throws(()=>d.plan({...card,paths:[path]}));d.plan(card);assert.throws(()=>d.plan(card));assert.throws(()=>v.start({id:"T1",baseSha:headSha}));v.start({id:"T1",baseSha});assert.throws(()=>v.submit({id:"T1",baseSha,headSha,pr:1,changedPaths:["src/other.mjs"]}))});
test("journal and task snapshots cannot mutate engine",()=>{const {engine,i}=submitted();const t=engine.get("T1");t.state="VERIFIED";engine.history().length=0;assert.equal(engine.get("T1").state,"REVIEW");assert.equal(engine.history().length,3);i.review(pass)});
test("stress: 1000 invalid submissions do not mutate history",()=>{const {engine,i}=submitted();for(let n=0;n<1000;n++)assert.throws(()=>i.review({...pass,evidence:[]}));assert.equal(engine.history().length,3);assert.equal(engine.get("T1").state,"REVIEW")});

test("risk requires an exact primitive value and portable paths reject aliases",()=>{const {engine,d,card}=setup();for(const risk of [["critical"],{toString:()=>"critical"},null,42])assert.throws(()=>d.plan({...card,risk}));for(const path of [".GIT/config","src/.git/config",".ENV.local",".GitHub/Workflows/x.yml","src/CON.txt","src/a.","src/a ","src/a\n","src/a\r","src/a:b","src/é.mjs","src/../x","src//x","src/.github/workflows/test.yml"])assert.throws(()=>d.plan({...card,paths:[path]}));assert.throws(()=>d.plan({...card,paths:["src/x.mjs","src/X.mjs"]}));assert.equal(engine.history().length,0);d.plan(card)});
