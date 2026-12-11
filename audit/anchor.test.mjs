import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {mkdtemp,mkdir,rm,readFile,writeFile,copyFile,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openWitness,openAnchoredJournal,readAnchoredHistory} from './witness.mjs';
const ledgerId='d'.repeat(32),writer=generateKeyPairSync('ed25519'),keys=Array.from({length:3},()=>generateKeyPairSync('ed25519'));
const context={ledgerId,verificationKey:writer.publicKey};
const op=i=>({operationId:i.toString(16).padStart(32,'0'),kind:'REQUEST',payloadDigest:createHash('sha256').update('synthetic-'+i).digest('hex')});
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'g-anchor-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const dirs=['primary','a','b','independent'].map(n=>join(root,n));
 for(const d of dirs)await mkdir(d,{mode:0o700});
 const config=i=>({directory:dirs[i+1],...context,inspectorSigningKey:keys[i].privateKey});
 const create=initialize=>keys.map((_,i)=>openWitness({...config(i),initialize}));
 const witnesses=create(true),cfg=w=>({replicas:w.slice(0,2),anchor:w[2],pinnedAnchorKey:keys[2].publicKey});
 const open=(w=witnesses,initialize=false,override={})=>openAnchoredJournal({directory:dirs[0],...context,signingKey:writer.privateKey,...cfg(w),initialize,...override});
 return {root,dirs,witnesses,create,cfg,open};
}
test('coordinated rollback of primary and both replicas across restart is rejected by independent anchor',async t=>{
 const f=await fixture(t),j=await f.open(f.witnesses,true);
 await j.append(op(1));await j.close();
 const p=join(f.dirs[0],'journal.ndjson'),old=await readFile(p);
 for(let i=1;i<=2;i++)await copyFile(join(f.dirs[i],'witness.sqlite'),join(f.root,'backup'+i));
 const next=await f.open();await next.append(op(2));await next.close();
 f.witnesses.forEach(w=>w.close());await writeFile(p,old);
 for(let i=1;i<=2;i++)await copyFile(join(f.root,'backup'+i),join(f.dirs[i],'witness.sqlite'));
 const w=f.create(false);
 assert.equal(w[0].snapshot().checkpoint.sequence,1);assert.equal(w[1].snapshot().checkpoint.sequence,1);assert.equal(w[2].snapshot().checkpoint.sequence,2);
 assert.throws(()=>readAnchoredHistory(f.cfg(w),context),/independent anchor disagreement/);
 await assert.rejects(f.open(w),/independent anchor disagreement/);
 assert.equal(w[2].snapshot().records[1].operationId,op(2).operationId);
 w.forEach(x=>x.close());
});
test('third anchor key is pinned, cannot reuse witness or omit anchor',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.open(f.witnesses,true,{anchor:undefined}),/third anchor required/);
 await assert.rejects(f.open(f.witnesses,true,{pinnedAnchorKey:keys[0].publicKey}),/key mismatch/);
 await assert.rejects(f.open(f.witnesses,true,{anchor:f.witnesses[0],pinnedAnchorKey:keys[0].publicKey}),/isolation/);
 f.witnesses.forEach(w=>w.close());
});
test('independent anchor failure prevents acknowledgement and poisons writer',async t=>{
 const f=await fixture(t),j=await f.open(f.witnesses,true);
 f.witnesses[2].close();await assert.rejects(j.append(op(1)),/unavailable/);
 assert.equal(f.witnesses[0].snapshot().records.length,0);
 assert.equal(f.witnesses[1].snapshot().records.length,0);
 await assert.rejects(j.append(op(2)));await assert.rejects(j.close());
 f.witnesses[0].close();f.witnesses[1].close();
 const w=f.create(false);await assert.rejects(f.open(w),/EEXIST/);
 // Test-only authorized recovery: writer.close() completed and no writer remains.
 // Preserve synthetic evidence before removing the retained crash lock.
 const lock=join(f.dirs[0],'writer.lock');
 await copyFile(lock,join(f.root,'retained-lock-evidence'));
 await copyFile(join(f.dirs[0],'journal.ndjson'),join(f.root,'unanchored-evidence'));
 await unlink(lock);
 await assert.rejects(f.open(w),/unanchored journal suffix/);w.forEach(x=>x.close());
});
test('interrupted replica commit leaves independent anchor ahead, no acknowledgement and no silent rollback',async t=>{
 const f=await fixture(t),j=await f.open(f.witnesses,true);
 f.witnesses[1].close();await assert.rejects(j.append(op(1)),/unavailable/);
 await assert.rejects(j.close());assert.equal(f.witnesses[2].snapshot().records.length,1);
 f.witnesses[0].close();f.witnesses[2].close();
 const w=f.create(false);assert.throws(()=>readAnchoredHistory(f.cfg(w),context),/disagreement/);w.forEach(x=>x.close());
});
test('1000 fully anchored durable writes; independent copy survives loss of all three original files',async t=>{
 const f=await fixture(t),start=performance.now(),j=await f.open(f.witnesses,true);
 const records=await Promise.all(Array.from({length:1000},(_,i)=>j.append(op(i+1))));await j.close();
 assert.deepEqual(readAnchoredHistory(f.cfg(f.witnesses),context).records,records);
 t.diagnostic('1000 four-copy durable appends and verification ms: '+Math.round(performance.now()-start));
 f.witnesses.forEach(w=>w.close());await unlink(join(f.dirs[0],'journal.ndjson'));
 for(let i=1;i<=2;i++)await unlink(join(f.dirs[i],'witness.sqlite'));
 const independent=openWitness({directory:f.dirs[3],...context,inspectorSigningKey:keys[2].privateKey});
 assert.deepEqual(independent.snapshot().records,records);independent.close();
});
