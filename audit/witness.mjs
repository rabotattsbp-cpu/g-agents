// Experimental local reference implementation. In deployment each witness must
// run in a separate trust domain, with independent storage and signing custody.
import {DatabaseSync} from 'node:sqlite';
import {createPublicKey,sign} from 'node:crypto';
import {lstatSync,openSync,closeSync,fsyncSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {verifyRecord,verifyJournal,verifyCheckpoint,verifyCheckpointHead,issueCheckpoint,openJournal} from './core.mjs';
const need=(v,m)=>{if(!v)throw Error(m)};
const keyBytes=k=>k.export({type:'spki',format:'der'}).toString('hex');
const same=(a,b)=>a.sequence===b.sequence&&a.head===b.head&&a.ledgerId===b.ledgerId;
function signHead(record,key){
 const c={ledgerId:record.ledgerId,sequence:record.sequence,head:record.hash};
 return {...c,signature:sign(null,Buffer.from(JSON.stringify(['G-AUDIT-CHECKPOINT-0.1',[c.ledgerId,c.sequence,c.head]])),key).toString('base64url')};
}
export function openWitness({directory,ledgerId,verificationKey,inspectorSigningKey,initialize=false}){
 const inspectorKey=createPublicKey(inspectorSigningKey);
 need(inspectorSigningKey.type==='private'&&inspectorSigningKey.asymmetricKeyType==='ed25519'&&verificationKey.type==='public'&&verificationKey.asymmetricKeyType==='ed25519'&&keyBytes(inspectorKey)!==keyBytes(verificationKey),'independent Ed25519 keys required');
 need(typeof initialize==='boolean','invalid initialization');
 const d=lstatSync(directory);need(d.isDirectory()&&!d.isSymbolicLink()&&(d.mode&0o077)===0,'private witness directory required');
 const root=realpathSync(directory),path=join(root,'witness.sqlite');
 if(initialize){const fd=openSync(path,'wx',0o600);closeSync(fd)}
 const original=lstatSync(path);need(original.isFile()&&!original.isSymbolicLink()&&original.nlink===1&&(original.mode&0o077)===0,'private witness file required');
 function checkFile(){const s=lstatSync(path);need(s.isFile()&&s.nlink===1&&s.dev===original.dev&&s.ino===original.ino,'witness removed or replaced')}
 const db=new DatabaseSync(path);let closed=false,failed=false,head;
 function check(){need(!closed&&!failed,'witness unavailable');checkFile()}
 function transact(fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result}catch(e){try{db.exec('ROLLBACK')}catch{}throw e}}
 try{
  db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA busy_timeout=1000');
  if(initialize){
   const c=issueCheckpoint([],{ledgerId,verificationKey,inspectorSigningKey});
   transact(()=>{db.exec('CREATE TABLE entries (seq INTEGER PRIMARY KEY, operation_id TEXT UNIQUE NOT NULL, record TEXT NOT NULL); CREATE TABLE anchor (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL)');db.prepare('INSERT INTO anchor VALUES(1,?)').run(JSON.stringify(c))});
   const fd=openSync(root,'r');try{fsyncSync(fd)}finally{closeSync(fd)}
  }
  const readHead=()=>JSON.parse(db.prepare('SELECT body FROM anchor WHERE id=1').get().body);
  const readRecords=()=>db.prepare('SELECT record FROM entries ORDER BY seq').all().map(row=>JSON.parse(row.record));
  function snapshot(){
   check();const result=transact(()=>{
    const checkpoint=readHead(),records=readRecords();
    const state=verifyCheckpoint(records,{ledgerId,verificationKey,inspectorKey,checkpoint});
    need(state.unanchored===0,'witness unanchored suffix');
    if(head)need(same(checkpoint,head)&&checkpoint.signature===head.signature,'live witness rollback');
    return {checkpoint,records};
   });checkFile();return result;
  }
  head=snapshot().checkpoint;
  return Object.freeze({directory:root,ledgerId,inspectorKey,verificationKey,
   snapshot,
   append(record){
    check();try{
     const next=transact(()=>{
      const current=readHead();
      need(same(current,head)&&current.signature===head.signature,'live witness rollback');
      verifyRecord(record,ledgerId,head.sequence+1,head.head,verificationKey);
      const c=signHead(record,inspectorSigningKey);
      db.prepare('INSERT INTO entries VALUES(?,?,?)').run(record.sequence,record.operationId,JSON.stringify(record));
      db.prepare('UPDATE anchor SET body=? WHERE id=1').run(JSON.stringify(c));
      return c;
     });checkFile();head=next;return Object.freeze({...next});
    }catch(e){failed=true;throw e}
   },
   close(){need(!closed,'witness closed');closed=true;db.close()}
  });
 }catch(e){db.close();throw e}
}
function verifyPair(witnesses,{ledgerId,verificationKey}){
 need(Array.isArray(witnesses)&&witnesses.length===2,'two witnesses required');
 const [a,b]=witnesses;
 need(a.directory!==b.directory&&keyBytes(a.inspectorKey)!==keyBytes(b.inspectorKey)&&a.ledgerId===ledgerId&&b.ledgerId===ledgerId&&keyBytes(a.verificationKey)===keyBytes(verificationKey)&&keyBytes(b.verificationKey)===keyBytes(verificationKey),'witness isolation configuration invalid');
 return [a,b];
}
export function readReplicatedHistory(witnesses,context){
 const [a,b]=verifyPair(witnesses,context),x=a.snapshot(),y=b.snapshot();
 for(const [w,s] of [[a,x],[b,y]]){
  const state=verifyCheckpoint(s.records,{...context,inspectorKey:w.inspectorKey,checkpoint:s.checkpoint});
  need(state.unanchored===0,'witness incomplete');
 }
 need(same(x.checkpoint,y.checkpoint),'witness disagreement: possible rollback or interrupted commit');
 return Object.freeze({checkpoint:x.checkpoint,records:Object.freeze(x.records)});
}
export async function openReplicatedJournal({directory,ledgerId,signingKey,verificationKey,witnesses,initialize=false}){
 const context={ledgerId,verificationKey},[a,b]=verifyPair(witnesses,context);
 need(![a.directory,b.directory].includes(realpathSync(directory)),'writer must use separate directory');
 return openJournal({directory,ledgerId,signingKey,verificationKey,initialize,
  inspectorKey:a.inspectorKey,requireFullyAnchored:true,
  readTrustedCheckpoint:async()=>readReplicatedHistory(witnesses,context).checkpoint,
  commitRecord:async record=>{
   // Neither an isolated primary write nor a single witness is sufficient.
   for(const w of [a,b]){
    const c=await w.append(record);
    verifyCheckpointHead(c,{ledgerId,sequence:record.sequence,head:record.hash,inspectorKey:w.inspectorKey});
   }
  }
 });
}

// Strict mode: the third witness is a separately provisioned rollback anchor.
// Do not derive its key, directory, or endpoint from either replica or request data.
function verifyIndependentSet({replicas,anchor,pinnedAnchorKey},context){
 const [a,b]=verifyPair(replicas,context);
 need(anchor&&pinnedAnchorKey?.type==='public'&&pinnedAnchorKey.asymmetricKeyType==='ed25519','independent third anchor required');
 need(keyBytes(anchor.inspectorKey)===keyBytes(pinnedAnchorKey),'third anchor key mismatch');
 const all=[a,b,anchor];
 need(new Set(all.map(w=>w.directory)).size===3&&new Set(all.map(w=>keyBytes(w.inspectorKey))).size===3&&anchor.ledgerId===context.ledgerId&&keyBytes(anchor.verificationKey)===keyBytes(context.verificationKey)&&keyBytes(anchor.inspectorKey)!==keyBytes(context.verificationKey),'third anchor isolation configuration invalid');
 return all;
}
export function readAnchoredHistory(config,context){
 const all=verifyIndependentSet(config,context),snapshots=all.map(w=>w.snapshot());
 for(let i=0;i<all.length;i++){
  const s=snapshots[i],state=verifyCheckpoint(s.records,{...context,inspectorKey:all[i].inspectorKey,checkpoint:s.checkpoint});
  need(state.unanchored===0,'anchor incomplete history');
 }
 need(snapshots.every(s=>same(s.checkpoint,snapshots[2].checkpoint)),'independent anchor disagreement: possible coordinated rollback or interrupted commit');
 return Object.freeze({checkpoint:Object.freeze(snapshots[2].checkpoint),records:Object.freeze(snapshots[2].records.map(Object.freeze))});
}
export async function openAnchoredJournal({directory,ledgerId,signingKey,verificationKey,replicas,anchor,pinnedAnchorKey,initialize=false}){
 const context={ledgerId,verificationKey},config={replicas:Object.freeze([...replicas]),anchor,pinnedAnchorKey},all=verifyIndependentSet(config,context);
 need(!all.some(w=>w.directory===realpathSync(directory)),'writer must use separate directory');
 return openJournal({directory,ledgerId,signingKey,verificationKey,initialize,
  inspectorKey:pinnedAnchorKey,requireFullyAnchored:true,
  readTrustedCheckpoint:async()=>readAnchoredHistory(config,context).checkpoint,
  commitRecord:async record=>{
   // Advance the independent anchor FIRST. A crash may leave it ahead,
   // but must never permit acknowledged operations without this anchor.
   for(const w of [all[2],all[0],all[1]]){
    const c=await w.append(record);
    verifyCheckpointHead(c,{ledgerId,sequence:record.sequence,head:record.hash,inspectorKey:w.inspectorKey});
   }
  }
 });
}
