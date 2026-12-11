import {createHash,createPublicKey,sign,verify,timingSafeEqual} from 'node:crypto';
import {open,lstat,unlink} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';

const hex64=/^[0-9a-f]{64}$/;
const hex32=/^[0-9a-f]{32}$/;
const sigRE=/^[A-Za-z0-9_-]{86}$/;
const kinds=new Set(['REQUEST','RESULT','ERROR','CHANGE','REVIEW']);
const need=(x,m)=>{if(!x)throw new Error(m)};
const digest=x=>createHash('sha256').update(x).digest('hex');
const bytes=x=>Buffer.from(JSON.stringify(x),'utf8');
const fields=(x,names)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===names.split(',').sort().join(',');
const key=(k,type)=>{need(k?.type===type&&k.asymmetricKeyType==='ed25519','Ed25519 key required');return k};
const pub=k=>key(k,'public').export({type:'spki',format:'der'});
const sameKey=(a,b)=>{const x=pub(a),y=pub(b);return x.length===y.length&&timingSafeEqual(x,y)};
const signed=(k,domain,x)=>sign(null,bytes([domain,x]),key(k,'private')).toString('base64url');
function validSignature(k,domain,x,s){if(typeof s!=='string'||!sigRE.test(s))return false;const raw=Buffer.from(s,'base64url');return raw.length===64&&raw.toString('base64url')===s&&verify(null,bytes([domain,x]),key(k,'public'),raw)}
const isHex=(x,re)=>typeof x==='string'&&re.test(x);
function genesis(id){need(isHex(id,hex32),'invalid ledger id');return digest(bytes(['G-AUDIT-GENESIS-0.1',id]))}
function operation(o){need(fields(o,'operationId,kind,payloadDigest')&&isHex(o.operationId,hex32)&&kinds.has(o.kind)&&isHex(o.payloadDigest,hex64),'invalid operation metadata');return [o.operationId,o.kind,o.payloadDigest]}
function recordBody(r){return [r.ledgerId,r.sequence,r.previousHash,r.operationId,r.kind,r.payloadDigest]}
export function verifyRecord(r,id,seq,previousHash,verificationKey){
 need(fields(r,'ledgerId,sequence,previousHash,operationId,kind,payloadDigest,hash,signature'),'invalid record shape');
 need(r.ledgerId===id&&r.sequence===seq&&Number.isSafeInteger(r.sequence)&&r.previousHash===previousHash,'broken sequence or chain');
 operation({operationId:r.operationId,kind:r.kind,payloadDigest:r.payloadDigest});
 const hash=digest(bytes(['G-AUDIT-RECORD-0.1',recordBody(r)]));
 need(r.hash===hash&&validSignature(verificationKey,'G-AUDIT-SIGNATURE-0.1',hash,r.signature),'invalid record hash or signature');
 return hash;
}
export function verifyJournal(records,{ledgerId,verificationKey}){
 key(verificationKey,'public');need(Array.isArray(records),'invalid journal');
 let head=genesis(ledgerId);
 const seen=new Set();
 for(let i=0;i<records.length;i++){const r=records[i];head=verifyRecord(r,ledgerId,i+1,head,verificationKey);need(!seen.has(r.operationId),'duplicate operation id');seen.add(r.operationId)}
 return Object.freeze({ledgerId,sequence:records.length,head});
}
function checkpointBody(c){return [c.ledgerId,c.sequence,c.head]}
export function verifyCheckpointHead(c,{ledgerId,sequence,head,inspectorKey}){
 need(fields(c,'ledgerId,sequence,head,signature')&&c.ledgerId===ledgerId&&c.sequence===sequence&&c.head===head&&Number.isSafeInteger(sequence)&&sequence>=0&&isHex(head,hex64),'checkpoint head mismatch');
 need(validSignature(inspectorKey,'G-AUDIT-CHECKPOINT-0.1',checkpointBody(c),c.signature),'invalid checkpoint signature');return true;
}
export function verifyCheckpoint(records,{ledgerId,verificationKey,inspectorKey,checkpoint}){
 need(!sameKey(verificationKey,inspectorKey),'Inspector key must be independent');
 const state=verifyJournal(records,{ledgerId,verificationKey});
 const c=checkpoint;
 need(fields(c,'ledgerId,sequence,head,signature')&&c.ledgerId===ledgerId&&Number.isSafeInteger(c.sequence)&&c.sequence>=0&&isHex(c.head,hex64),'invalid checkpoint');
 need(validSignature(inspectorKey,'G-AUDIT-CHECKPOINT-0.1',checkpointBody(c),c.signature),'invalid checkpoint signature');
 need(c.sequence<=state.sequence,'journal truncated before checkpoint');
 need(c.head===(c.sequence===0?genesis(ledgerId):records[c.sequence-1].hash),'checkpoint history mismatch');
 return Object.freeze({...state,anchoredThrough:c.sequence,unanchored:state.sequence-c.sequence});
}
// Run in the independent Inspector service, NOT inside the agent or writer process.
export function issueCheckpoint(records,{ledgerId,verificationKey,inspectorSigningKey,previousCheckpoint}){
 const inspectorKey=createPublicKey(key(inspectorSigningKey,'private'));
 need(!sameKey(verificationKey,inspectorKey),'Inspector key must be independent');
 const state=verifyJournal(records,{ledgerId,verificationKey});
 if(previousCheckpoint!==undefined){verifyCheckpoint(records,{ledgerId,verificationKey,inspectorKey,checkpoint:previousCheckpoint});need(state.sequence>previousCheckpoint.sequence,'checkpoint must advance')}
 const c={ledgerId,sequence:state.sequence,head:state.head};
 return Object.freeze({...c,signature:signed(inspectorSigningKey,'G-AUDIT-CHECKPOINT-0.1',checkpointBody(c))});
}
function createRecord(o,ledgerId,sequence,previousHash,signingKey){
 const [operationId,kind,payloadDigest]=operation(o);
 need(Number.isSafeInteger(sequence)&&sequence>0,'sequence exhausted');
 const r={ledgerId,sequence,previousHash,operationId,kind,payloadDigest};
 const hash=digest(bytes(['G-AUDIT-RECORD-0.1',recordBody(r)]));
 return Object.freeze({...r,hash,signature:signed(signingKey,'G-AUDIT-SIGNATURE-0.1',hash)});
}
// Dedicated service only. Directory must already exist and be accessible only to its owner.
// Exclusive lock is deliberately retained after a process crash; recovery is an operator action.
export async function openJournal({directory,ledgerId,signingKey,verificationKey,readTrustedCheckpoint,inspectorKey,initialize=false,checkpoint,commitRecord,requireFullyAnchored=false}){
 need(typeof requireFullyAnchored==='boolean'&&((requireFullyAnchored&&typeof commitRecord==='function')||(!requireFullyAnchored&&commitRecord===undefined)),'invalid durable replication configuration');
 need(checkpoint===undefined,'caller checkpoint forbidden');
 need(typeof readTrustedCheckpoint==='function','independent checkpoint required');
 need(typeof initialize==='boolean','invalid initialization mode');
 need(sameKey(createPublicKey(key(signingKey,'private')),verificationKey),'signing key mismatch');
 genesis(ledgerId);
 const d=await lstat(directory);need(d.isDirectory()&&!d.isSymbolicLink()&&(d.mode&0o077)===0,'private journal directory required');
 const lockPath=join(directory,'writer.lock'),filePath=join(directory,'journal.ndjson');
 const lock=await open(lockPath,'wx',0o600);
 let file;
 try{
  // This reader is provisioned by the trusted service, not by an agent/request.
  // Never create a missing existing ledger. Bootstrap requires a signed genesis.
  const anchor=await readTrustedCheckpoint(ledgerId);
  need(anchor!==null&&anchor!==undefined,'independent checkpoint unavailable');
  if(initialize){verifyCheckpoint([],{ledgerId,verificationKey,inspectorKey,checkpoint:anchor});need(anchor.sequence===0,'initialization requires genesis')}
  const flags=constants.O_RDWR|constants.O_APPEND|constants.O_NOFOLLOW|(initialize?constants.O_CREAT|constants.O_EXCL:0);
  file=await open(filePath,flags,0o600);
  const st=await file.stat();need(st.isFile()&&(st.mode&0o077)===0&&st.nlink===1,'private regular journal required');
  let expectedSize=st.size;
  async function checkFile(){
   const current=await file.stat(),entry=await lstat(filePath);
   need(current.nlink===1&&entry.isFile()&&!entry.isSymbolicLink()&&entry.nlink===1&&entry.dev===current.dev&&entry.ino===current.ino&&current.size===expectedSize&&entry.size===expectedSize,'journal removed, replaced or truncated');
  }
  const raw=await file.readFile({encoding:'utf8'});
  need(!raw.length||raw.endsWith('\n'),'incomplete journal tail');
  const records=raw.length?raw.slice(0,-1).split('\n').map(s=>JSON.parse(s)):[];
  let state=verifyJournal(records,{ledgerId,verificationKey});
  const anchored=verifyCheckpoint(records,{ledgerId,verificationKey,inspectorKey,checkpoint:anchor});
  if(requireFullyAnchored)need(anchored.unanchored===0,'unanchored journal suffix requires recovery');
  await checkFile();
  const seen=new Set(records.map(r=>r.operationId));
  const dir=await open(directory,'r');try{await dir.sync()}finally{await dir.close()}
  let pending=Promise.resolve(),failure=null,closing=false;
  const append=o=>{
   if(closing)return Promise.reject(new Error('journal closed'));
   let data;try{const [operationId,kind,payloadDigest]=operation(o);data={operationId,kind,payloadDigest}}catch(e){return Promise.reject(e)}
   const work=pending.then(async()=>{
    if(failure)throw failure;
    need(!seen.has(data.operationId),'duplicate operation id');
    const r=createRecord(data,ledgerId,state.sequence+1,state.head,signingKey);
    try{
     await checkFile();
     const line=JSON.stringify(r)+'\n';
     await file.writeFile(line,'utf8');await file.sync();
     expectedSize+=Buffer.byteLength(line,'utf8');await checkFile();
     if(requireFullyAnchored){await commitRecord(r);await checkFile()}
    }catch(e){failure=e;throw e}
    seen.add(r.operationId);state={ledgerId,sequence:r.sequence,head:r.hash};return r;
   });
   pending=work.catch(()=>{});return work;
  };
  return Object.freeze({append,async close(){
   need(!closing,'journal already closing');closing=true;await pending;
   // Do not release a potentially inconsistent writer after a failed durable write.
   try{if(!failure){try{await checkFile()}catch(e){failure=e}}await file.close()}finally{await lock.close()}
   if(failure)throw failure;
   await unlink(lockPath);
  }});
 }catch(e){try{if(file)await file.close()}finally{await lock.close();await unlink(lockPath)}throw e}
}
