import test from "node:test";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync,readFileSync,linkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {openJournal} from "../src/journal.mjs";
const baseSha="a".repeat(40),headSha="b".repeat(40),registrySha="c".repeat(40);
function fixture(t){const d=mkdtempSync(join(tmpdir(),"g-reg-"));chmodSync(d,0o700);t.after(()=>rmSync(d,{recursive:true,force:true}));return d}
function review(t){const d=fixture(t),j=openJournal(d);j.act("Director","plan",{id:"T",project:"g-agents",baseSha,registrySha,goal:"fixture",paths:["x"],risk:"critical",checks:["test"]});j.act("Developer","start",{id:"T",baseSha});j.act("Developer","submit",{id:"T",baseSha,headSha,pr:1,changedPaths:["x"]});return {d,j}}
test("regression: FIFO rejected without opening a blocking stream",{timeout:3000},t=>{const d=fixture(t);execFileSync("mkfifo",[join(d,"journal.json")]);assert.throws(()=>openJournal(d).history(),/unsafe journal/);});
test("regression: permissions rechecked on open handle",t=>{const d=fixture(t),j=openJournal(d);chmodSync(d,0o755);assert.throws(()=>j.history(),/owner-only/);assert.throws(()=>j.act("Director","plan",{}),/owner-only/);});
test("regression: hard-linked snapshots rejected",t=>{const {d,j}=review(t);linkSync(join(d,"journal.json"),join(d,"duplicate"));assert.throws(()=>j.history(),/unsafe journal/);});
test("regression: nested ignored fields cannot reach disk",t=>{const {d,j}=review(t),file=join(d,"journal.json"),before=readFileSync(file,"utf8");const evidence=[1,2,3].map(n=>({check:"test",headSha,result:"success",runId:String(n)}));const pass={id:"T",baseSha,headSha,verdict:"PASS",evidence,independent:true,compatibility:true,stress:true};assert.throws(()=>j.act("Inspector","review",{...pass,reason:{secret:"fixture"}}),/invalid text/);assert.throws(()=>j.act("Inspector","review",{...pass,verdict:"FAIL",reason:"failed",evidence:[{check:{nested:true},headSha,result:"success",runId:"1"}]}),/invalid evidence/);assert.equal(readFileSync(file,"utf8"),before);assert.equal(j.get("T").state,"REVIEW");});
test("regression: malformed snapshot does not recreate empty journal",t=>{const {d,j}=review(t);writeFileSync(join(d,"journal.json"),"{");assert.throws(()=>j.history());assert.equal(readFileSync(join(d,"journal.json"),"utf8"),"{");});

test("regression: noncanonical journal events fail closed even with recomputed digest",t=>{const {d,j}=review(t),file=join(d,"journal.json"),before=readFileSync(file,"utf8");for(const mutate of [x=>{x.events[0].extra="fixture"},x=>{x.events[0].input.extra="fixture"}]){const data=JSON.parse(before);mutate(data);data.digest=createHash("sha256").update(JSON.stringify(data.events)).digest("hex");const altered=JSON.stringify(data);writeFileSync(file,altered);assert.throws(()=>j.history(),/invalid event|noncanonical/);assert.equal(readFileSync(file,"utf8"),altered)}writeFileSync(file,before);assert.equal(j.get("T").state,"REVIEW")});
