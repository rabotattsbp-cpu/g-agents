import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,readFileSync,writeFileSync,chmodSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openJournal} from "../src/journal.mjs";
const baseSha="a".repeat(40),registrySha="b".repeat(40),headSha="c".repeat(40);
const plan={id:"T1",project:"g-agents",baseSha,registrySha,goal:"synthetic fixture",paths:["src/x.mjs"],risk:"critical",checks:["test"]};
function fixture(t){const dir=mkdtempSync(join(tmpdir(),"g-agents-"));chmodSync(dir,0o700);t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir}
test("restart restores handoff and independent historical evidence",t=>{
 const dir=fixture(t),j=openJournal(dir);j.act("Director","plan",plan);
 openJournal(dir).act("Developer","start",{id:"T1",baseSha});
 openJournal(dir).act("Developer","submit",{id:"T1",baseSha,headSha,pr:1,changedPaths:["src/x.mjs"]});
 const evidence=[1,2,3].map(n=>({check:"test",headSha,result:"success",runId:String(n)}));
 openJournal(dir).act("Inspector","review",{id:"T1",baseSha,headSha,verdict:"PASS",evidence,independent:true,compatibility:true,stress:true});
 assert.equal(openJournal(dir).get("T1").state,"VERIFIED");assert.equal(openJournal(dir).history().length,4);
 assert.throws(()=>openJournal(dir).act("Director","release",{id:"T1"}));
});
test("failed command leaves stored journal byte-identical",t=>{
 const dir=fixture(t),j=openJournal(dir);j.act("Director","plan",plan);
 const path=join(dir,"journal.json"),before=readFileSync(path,"utf8");
 for(let i=0;i<100;i++)assert.throws(()=>j.act("Developer","start",{id:"T1",baseSha:headSha}));
 assert.equal(readFileSync(path,"utf8"),before);
});
test("corruption is rejected without replacing the file",t=>{
 const dir=fixture(t),j=openJournal(dir);j.act("Director","plan",plan);
 const path=join(dir,"journal.json"),raw=JSON.parse(readFileSync(path,"utf8"));raw.events[0].input.goal="changed";
 writeFileSync(path,JSON.stringify(raw));assert.throws(()=>j.history(),/integrity/);assert.throws(()=>j.act("Developer","start",{id:"T1",baseSha}),/integrity/);
 assert.equal(JSON.parse(readFileSync(path,"utf8")).events[0].input.goal,"changed");
});
test("existing writer lock fails closed",t=>{
 const dir=fixture(t),j=openJournal(dir);writeFileSync(join(dir,"journal.lock"),"",{mode:0o600});
 assert.throws(()=>j.act("Director","plan",plan),{code:"EEXIST"});assert.deepEqual(j.history(),[]);
});
test("public directories and symlink journals rejected",t=>{
 const dir=fixture(t);chmodSync(dir,0o755);assert.throws(()=>openJournal(dir),/owner-only/);chmodSync(dir,0o700);
 const dest=join(dir,"target");writeFileSync(dest,"{}",{mode:0o600});symlinkSync(dest,join(dir,"journal.json"));assert.throws(()=>openJournal(dir).history());
});
test("unrecognized input fields are not persisted",t=>{
 const dir=fixture(t),j=openJournal(dir);j.act("Director","plan",{...plan,extra:"not stored"});
 assert.ok(!readFileSync(join(dir,"journal.json"),"utf8").includes("not stored"));
});
