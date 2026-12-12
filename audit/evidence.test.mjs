import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openWitness,openAnchoredJournal,readAnchoredHistory} from './witness.mjs';
import {publicKeyBytes,evidenceIdentity,verifyEvidence,writeEvidence} from './evidence.mjs';
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'g-evidence-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const dirs=['primary','a','b','c','export'].map(n=>join(root,n));
 for(const d of dirs)await mkdir(d,{mode:0o700});
 const writer=generateKeyPairSync('ed25519'),keys=Array.from({length:3},()=>generateKeyPairSync('ed25519'));
 const context={ledgerId:'a'.repeat(32),verificationKey:writer.publicKey};
 const witnesses=keys.map((k,i)=>openWitness({directory:dirs[i+1],...context,inspectorSigningKey:k.privateKey,initialize:true}));
 const config={replicas:witnesses.slice(0,2),anchor:witnesses[2],pinnedAnchorKey:keys[2].publicKey};
 const journal=await openAnchoredJournal({directory:dirs[0],...context,...config,signingKey:writer.privateKey,initialize:true});
 const append=i=>journal.append({operationId:i.toString(16).padStart(32,'0'),kind:'REQUEST',payloadDigest:createHash('sha256').update('synthetic-'+i).digest('hex')});
 const get=()=>{
  const h=readAnchoredHistory(config,context);
  return {format:'g-audit-evidence-0.1',ledgerId:context.ledgerId,sequence:h.checkpoint.sequence,head:h.checkpoint.head,writerKey:publicKeyBytes(writer.publicKey),witnesses:witnesses.map((w,i)=>({publicKey:publicKeyBytes(keys[i].publicKey),checkpoint:w.snapshot().checkpoint})),records:h.records};
 };
 await append(1);const older=get();await append(2);const evidence=get(),receipt=evidenceIdentity(evidence);
 await journal.close();witnesses.forEach(w=>w.close());
 return {dirs,evidence,receipt,older};
}
test('portable evidence survives deletion of all four original stores',async t=>{
 const f=await fixture(t);
 await writeEvidence(f.dirs[4],f.evidence,f.receipt);
 await assert.rejects(writeEvidence(f.dirs[4],f.evidence,f.receipt),/EEXIST/);
 for(const d of f.dirs.slice(0,4))await rm(d,{recursive:true});
 const e=JSON.parse(await readFile(join(f.dirs[4],'evidence.json'),'utf8'));
 const r=JSON.parse(await readFile(join(f.dirs[4],'receipt.json'),'utf8'));
 assert.equal(verifyEvidence(e,r).sequence,2);
});
test('old signed snapshot cannot satisfy newer separately retained receipt',async t=>{
 const f=await fixture(t);assert.throws(()=>verifyEvidence(f.older,f.receipt),/trusted receipt mismatch/);
});
test('reject changed payload, missing record, missing witness, changed key or missing receipt',async t=>{
 const f=await fixture(t);
 for(const change of [
  e=>e.records[0].payloadDigest='0'.repeat(64),
  e=>e.records.pop(),
  e=>e.witnesses.pop(),
  e=>e.witnesses[0].publicKey=e.witnesses[1].publicKey,
  e=>e.witnesses[0].checkpoint.signature='A'.repeat(86)
 ]){
  const e=structuredClone(f.evidence);change(e);assert.throws(()=>verifyEvidence(e,f.receipt));
 }
 assert.throws(()=>verifyEvidence(f.evidence,null),/trusted receipt/);
});
