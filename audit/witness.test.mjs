import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {mkdtemp,mkdir,rm,readFile,writeFile,copyFile,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openWitness,openReplicatedJournal,readReplicatedHistory} from './witness.mjs';
const ledgerId='c'.repeat(32),writer=generateKeyPairSync('ed25519'),keys=[generateKeyPairSync('ed25519'),generateKeyPairSync('ed25519')];
const context={ledgerId,verificationKey:writer.publicKey};
const op=i=>({operationId:i.toString(16).padStart(32,'0'),kind:'REQUEST',payloadDigest:createHash('sha256').update('synthetic-'+i).digest('hex')});
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'g-witness-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const dirs=['primary','a','b'].map(n=>join(root,n));for(const d of dirs)await mkdir(d,{mode:0o700});
 const config=i=>({directory:dirs[i+1],...context,inspectorSigningKey:keys[i].privateKey});
 const witnesses=keys.map((_,i)=>openWitness({...config(i),initialize:true}));
 const open=(w=witnesses,initialize=false)=>openReplicatedJournal({directory:dirs[0],...context,signingKey:writer.privateKey,witnesses:w,initialize});
 return {root,dirs,config,witnesses,open};
}
test('every acknowledged record survives primary removal in two signed full replicas; 1000 concurrent appends',async t=>{
 const f=await fixture(t);const start=performance.now(),j=await f.open(f.witnesses,true);
 const records=await Promise.all(Array.from({length:1000},(_,i)=>j.append(op(i+1))));await j.close();
 const saved=readReplicatedHistory(f.witnesses,context);assert.equal(saved.checkpoint.sequence,1000);assert.deepEqual(saved.records,records);
 t.diagnostic('1000 fully replicated durable appends and verification ms: '+Math.round(performance.now()-start));
 const again=await f.open();await again.close();
 await unlink(join(f.dirs[0],'journal.ndjson'));await assert.rejects(f.open(),/ENOENT/);
 assert.deepEqual(readReplicatedHistory(f.witnesses,context).records,records);
 f.witnesses.forEach(w=>w.close());
});
test('single witness rollback across restart is detected even if restored database is internally valid',async t=>{
 const f=await fixture(t),p=join(f.dirs[1],'witness.sqlite'),backup=join(f.root,'backup.sqlite');
 await copyFile(p,backup);const j=await f.open(f.witnesses,true);await j.append(op(1));await j.close();
 f.witnesses.forEach(w=>w.close());await copyFile(backup,p);
 const w=keys.map((_,i)=>openWitness(f.config(i)));
 assert.throws(()=>readReplicatedHistory(w,context),/disagreement/);
 await assert.rejects(f.open(w),/disagreement/);w.forEach(x=>x.close());
});
test('failure between replica commits never acknowledges operation and restart rejects divergence',async t=>{
 const f=await fixture(t),j=await f.open(f.witnesses,true);
 f.witnesses[1].close();await assert.rejects(j.append(op(1)),/unavailable/);
 await assert.rejects(j.append(op(2)));await assert.rejects(j.close());
 assert.equal(f.witnesses[0].snapshot().records.length,1);f.witnesses[0].close();
 const w=keys.map((_,i)=>openWitness(f.config(i)));
 assert.throws(()=>readReplicatedHistory(w,context),/disagreement/);w.forEach(x=>x.close());
});
test('primary rollback cannot hide acknowledged tail and duplicate witness is forbidden',async t=>{
 const f=await fixture(t),j=await f.open(f.witnesses,true);await j.append(op(1));
 const file=join(f.dirs[0],'journal.ndjson'),old=await readFile(file);await j.append(op(2));await j.close();
 await writeFile(file,old);await assert.rejects(f.open(),/truncated/);
 await assert.rejects(f.open([f.witnesses[0],f.witnesses[0]]),/isolation/);
 f.witnesses.forEach(w=>w.close());
});
test('missing witness is not recreated, explicit reinitialization of existing witness rejected',async t=>{
 const f=await fixture(t);f.witnesses.forEach(w=>w.close());
 assert.throws(()=>openWitness({...f.config(0),initialize:true}),/EEXIST/);
 await unlink(join(f.dirs[1],'witness.sqlite'));assert.throws(()=>openWitness(f.config(0)),/ENOENT/);
});
