import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openJournal,verifyJournal,issueCheckpoint,verifyCheckpoint} from './core.mjs';

const ledgerId='a'.repeat(32);
const writer=generateKeyPairSync('ed25519'),inspector=generateKeyPairSync('ed25519');
const context={ledgerId,verificationKey:writer.publicKey};
const writerContext={...context,signingKey:writer.privateKey};
const inspectContext={...context,inspectorSigningKey:inspector.privateKey};
const op=i=>({operationId:i.toString(16).padStart(32,'0'),kind:'REQUEST',payloadDigest:createHash('sha256').update('synthetic-'+i).digest('hex')});
async function fixture(t,n=4){const directory=await mkdtemp(join(tmpdir(),'g-audit-'));t.after(()=>rm(directory,{recursive:true,force:true}));const journal=await openJournal({directory,...writerContext});const records=await Promise.all(Array.from({length:n},(_,i)=>journal.append(op(i+1))));await journal.close();return {directory,records,checkpoint:issueCheckpoint(records,inspectContext)}}
const verifyAt=(records,checkpoint)=>verifyCheckpoint(records,{...context,checkpoint,inspectorKey:inspector.publicKey});
test('durable serialized concurrent writes, exact sequence and restart',async t=>{
 const {directory,records,checkpoint}=await fixture(t,32);
 assert.deepEqual(records.map(x=>x.sequence),Array.from({length:32},(_,i)=>i+1));
 const persisted=(await readFile(join(directory,'journal.ndjson'),'utf8')).trimEnd().split('\n').map(JSON.parse);
 assert.deepEqual(persisted,records);assert.equal(verifyAt(persisted,checkpoint).unanchored,0);
 await assert.rejects(openJournal({directory,...writerContext}),/checkpoint required/);
 const j=await openJournal({directory,...writerContext,checkpoint,inspectorKey:inspector.publicKey});
 await assert.rejects(openJournal({directory,...writerContext,checkpoint,inspectorKey:inspector.publicKey}),/EEXIST/);
 await assert.rejects(j.append(op(1)),/duplicate/);
 const next=await j.append(op(33));assert.equal(next.sequence,33);await j.close();
 assert.equal(verifyAt([...records,next],checkpoint).unanchored,1);
});
test('gap, interior deletion, reorder, substitution and wrong signature are rejected',async t=>{
 const {records,checkpoint}=await fixture(t);
 for(const bad of [[records[0],...records.slice(2)],[records[1],records[0],...records.slice(2)],[{...records[0],sequence:2},...records.slice(1)],[{...records[0],payloadDigest:'b'.repeat(64)},...records.slice(1)],[{...records[0],signature:'A'.repeat(86)},...records.slice(1)],[{...records[0],extra:'unexpected'},...records.slice(1)]])assert.throws(()=>verifyAt(bad,checkpoint));
});
test('tail deletion, complete deletion, wrong ledger, forged checkpoint, same key and stale anchor semantics',async t=>{
 const {records,checkpoint}=await fixture(t);
 assert.throws(()=>verifyAt(records.slice(0,-1),checkpoint),/truncated/);
 assert.throws(()=>verifyAt([],checkpoint),/truncated/);
 assert.throws(()=>verifyAt(records,{...checkpoint,head:'f'.repeat(64)}),/signature/);
 assert.throws(()=>verifyJournal(records,{...context,ledgerId:'b'.repeat(32)}));
 assert.throws(()=>issueCheckpoint(records,{...context,inspectorSigningKey:writer.privateKey}),/independent/);
 const old=issueCheckpoint(records.slice(0,2),inspectContext);
 assert.equal(verifyAt(records,old).unanchored,2);
 assert.throws(()=>issueCheckpoint(records.slice(0,2),{...inspectContext,previousCheckpoint:checkpoint}),/truncated/);
 assert.equal(issueCheckpoint(records,{...inspectContext,previousCheckpoint:old}).sequence,4);
});
test('even a validly signed alternate history conflicts with independent checkpoint',async t=>{
 const a=await fixture(t),directory=await mkdtemp(join(tmpdir(),'g-audit-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const j=await openJournal({directory,...writerContext});
 const b=await Promise.all([10,11,12,13].map(i=>j.append(op(i))));await j.close();
 assert.equal(verifyJournal(b,context).sequence,4);assert.throws(()=>verifyAt(b,a.checkpoint),/history mismatch/);
});
test('partial write on disk fails closed; arbitrary payload rejected',async t=>{
 const {directory,checkpoint}=await fixture(t);
 const j=await openJournal({directory,...writerContext,checkpoint,inspectorKey:inspector.publicKey});
 await assert.rejects(j.append({...op(99),privateText:'synthetic test only'}),/metadata/);await j.close();
 const p=join(directory,'journal.ndjson');await writeFile(p,(await readFile(p,'utf8'))+'{');
 await assert.rejects(openJournal({directory,...writerContext,checkpoint,inspectorKey:inspector.publicKey}),/incomplete journal tail/);
});
test('load: 1000 concurrent requests without an artificial request cap',async t=>{
 const start=performance.now();const {records,checkpoint}=await fixture(t,1000);
 assert.equal(verifyAt(records,checkpoint).sequence,1000);
 t.diagnostic('1000 durable appends plus verification elapsed ms: '+Math.round(performance.now()-start));
});
