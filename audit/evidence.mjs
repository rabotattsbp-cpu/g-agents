// Portable read-only evidence. Does not authorize a new writer or a rollback.
import {createPublicKey,createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
import {join} from 'node:path';
import {verifyJournal,verifyCheckpoint} from './core.mjs';
const need=(v,m)=>{if(!v)throw Error(m)};
const exact=(x,fields)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const fingerprint=k=>createHash('sha256').update(Buffer.from(k,'base64')).digest('hex');
export const publicKeyBytes=k=>k.export({type:'spki',format:'der'}).toString('base64');
function key(encoded){
 need(typeof encoded==='string'&&encoded.length<=256,'invalid public key');
 const k=createPublicKey({key:Buffer.from(encoded,'base64'),type:'spki',format:'der'});
 need(k.asymmetricKeyType==='ed25519'&&publicKeyBytes(k)===encoded,'invalid Ed25519 public key');return k;
}
export function evidenceIdentity(e){
 return {ledgerId:e.ledgerId,sequence:e.sequence,head:e.head,writerFingerprint:fingerprint(e.writerKey),witnessFingerprints:e.witnesses.map(w=>fingerprint(w.publicKey))};
}
export function verifyEvidence(e,expected){
 need(exact(e,['format','ledgerId','sequence','head','writerKey','witnesses','records'])&&e.format==='g-audit-evidence-0.1','invalid evidence');
 need(exact(expected,['ledgerId','sequence','head','writerFingerprint','witnessFingerprints'])&&Array.isArray(expected.witnessFingerprints)&&expected.witnessFingerprints.length===3,'trusted receipt required');
 need(Array.isArray(e.witnesses)&&e.witnesses.length===3&&e.witnesses.every(w=>exact(w,['publicKey','checkpoint'])),'three witnesses required');
 const identity=evidenceIdentity(e);
 for(const field of ['ledgerId','sequence','head','writerFingerprint'])need(identity[field]===expected[field],'trusted receipt mismatch');
 need(identity.witnessFingerprints.every((v,i)=>v===expected.witnessFingerprints[i]),'trusted witness key mismatch');
 need(new Set([identity.writerFingerprint,...identity.witnessFingerprints]).size===4,'distinct signing keys required');
 const context={ledgerId:e.ledgerId,verificationKey:key(e.writerKey)};
 const state=verifyJournal(e.records,context);
 need(state.sequence===e.sequence&&state.head===e.head,'evidence chain mismatch');
 for(const w of e.witnesses){
  const v=verifyCheckpoint(e.records,{...context,inspectorKey:key(w.publicKey),checkpoint:w.checkpoint});
  need(v.anchoredThrough===e.sequence&&v.unanchored===0,'incomplete witness checkpoint');
 }
 return state;
}
export async function writeEvidence(directory,e,expected){
 verifyEvidence(e,expected);
 const file=await open(join(directory,'evidence.json'),'wx',0o600);
 try{await file.writeFile(JSON.stringify(e)+'\n');await file.sync()}finally{await file.close()}
 const pin=await open(join(directory,'receipt.json'),'wx',0o600);
 try{await pin.writeFile(JSON.stringify(expected)+'\n');await pin.sync()}finally{await pin.close()}
 const dir=await open(directory,'r');try{await dir.sync()}finally{await dir.close()}
}
