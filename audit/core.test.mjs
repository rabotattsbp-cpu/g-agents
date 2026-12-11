import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,unlink,stat,truncate} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openJournal,verifyJournal,issueCheckpoint,verifyCheckpoint} from './core.mjs';

const ledgerId='a'.repeat(32);
const writer=generateKeyPairSync('ed25519'),inspector=generateKeyPairSync('ed25519');
const context={ledgerId,verificationKey:writer.publicKey};
const writerContext={...context,signingKey:writer.privateKey};
const inspectContext={...context,inspectorSigningKey:inspector.privateKey};
const trusted=checkpoint=>({inspectorKey:inspector.publicKey,readTrustedCheckpoint:async id=>{assert.equal(id,ledgerId);return checkpoint}});
const genesis=issueCheckpoint([],inspectContext);
const bootstrap={...trusted(genesis),initialize:true};
const op=i=>({operationId:i.toString(16).padStart(32,'0'),kind:'REQUEST',payloadDigest:createHash('sha256').update('synthetic-'+i).digest('hex')});
async function fixture(t,n=4){const directory=await mkdtemp(join(tmpdir(),'g-audit-'));t.after(()=>rm(directory,{recursive:true,force:true}));const journal=await openJournal({directory,...writerContext,...bootstrap});const records=await Promise.all(Array.from({length:n},(_,i)=>journal.append(op(i+1))));await journal.close();return {directory,records,checkpoint:issueCheckpoint(records,inspectContext)}}
const verifyAt=(records,checkpoint)=>verifyCheckpoint(records,{...context,checkpoint,inspectorKey:inspector.publicKey});
test('durable serialized concurrent writes, exact sequence and restart',async t=>{
 const {directory,records,checkpoint}=await fixture(t,32);
 assert.deepEqual(records.map(x=>x.sequence),Array.from({length:32},(_,i)=>i+1));
 const persisted=(await readFile(join(directory,'journal.ndjson'),'utf8')).trimEnd().split('\n').map(JSON.parse);
 assert.deepEqual(persisted,records);assert.equal(verifyAt(persisted,checkpoint).unanchored,0);
 await assert.rejects(openJournal({directory,...writerContext}),/checkpoint required/);
 const j=await openJournal({directory,...writerContext,...trusted(checkpoint)});
 await assert.rejects(openJournal({directory,...writerContext,...trusted(checkpoint)}),/EEXIST/);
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
 const j=await openJournal({directory,...writerContext,...bootstrap});
 const b=await Promise.all([10,11,12,13].map(i=>j.append(op(i))));await j.close();
 assert.equal(verifyJournal(b,context).sequence,4);assert.throws(()=>verifyAt(b,a.checkpoint),/history mismatch/);
});
test('partial write on disk fails closed; arbitrary payload rejected',async t=>{
 const {directory,checkpoint}=await fixture(t);
 const j=await openJournal({directory,...writerContext,...trusted(checkpoint)});
 await assert.rejects(j.append({...op(99),privateText:'synthetic test only'}),/metadata/);await j.close();
 const p=join(directory,'journal.ndjson');await writeFile(p,(await readFile(p,'utf8'))+'{');
 await assert.rejects(openJournal({directory,...writerContext,...trusted(checkpoint)}),/incomplete journal tail/);
});
test('load: 1000 concurrent requests without an artificial request cap',async t=>{
 const start=performance.now();const {records,checkpoint}=await fixture(t,1000);
 assert.equal(verifyAt(records,checkpoint).sequence,1000);
 t.diagnostic('1000 durable appends plus verification elapsed ms: '+Math.round(performance.now()-start));
});

test('trusted latest checkpoint rejects a valid stale prefix and caller supplied anchor',async t=>{
 const {directory,records,checkpoint}=await fixture(t);
 const old=issueCheckpoint(records.slice(0,2),inspectContext);
 assert.equal(verifyAt(records.slice(0,2),old).sequence,2);
 const path=join(directory,'journal.ndjson');
 await writeFile(path,records.slice(0,2).map(JSON.stringify).join('\n')+'\n');
 await assert.rejects(openJournal({directory,...writerContext,...trusted(checkpoint)}),/truncated/);
 await assert.rejects(openJournal({directory,...writerContext,...trusted(checkpoint),checkpoint:old}),/caller checkpoint forbidden/);
 await assert.rejects(openJournal({directory,...writerContext,inspectorKey:inspector.publicKey,readTrustedCheckpoint:async()=>null}),/unavailable/);
});
test('deleted journal never silently recreated, including empty ledger reopen',async t=>{
 const {directory,checkpoint}=await fixture(t);
 const path=join(directory,'journal.ndjson');
 await unlink(path);
 await assert.rejects(openJournal({directory,...writerContext,...trusted(checkpoint)}),/ENOENT/);
 await assert.rejects(stat(path),/ENOENT/);
 await assert.rejects(openJournal({directory,...writerContext,...trusted(checkpoint),initialize:true}),/truncated/);
 await assert.rejects(stat(path),/ENOENT/);
 const j=await openJournal({directory,...writerContext,...bootstrap});await j.close();
 await assert.rejects(openJournal({directory,...writerContext,...bootstrap}),/EEXIST/);
 await unlink(path);
 await assert.rejects(openJournal({directory,...writerContext,...trusted(genesis)}),/ENOENT/);
});
test('deletion or truncation during an active writer fails closed, no success acknowledgement',async t=>{
 for(const mutate of [p=>unlink(p),p=>truncate(p,0)]){
  const {directory,checkpoint}=await fixture(t);
  const j=await openJournal({directory,...writerContext,...trusted(checkpoint)});
  await mutate(join(directory,'journal.ndjson'));
  await assert.rejects(j.append(op(99)),/ENOENT|removed, replaced or truncated/);
  await assert.rejects(j.append(op(100)));
  await assert.rejects(j.close());
  assert.ok((await stat(join(directory,'writer.lock'))).isFile());
 }
});
