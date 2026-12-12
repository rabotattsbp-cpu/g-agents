// Trusted local audit service for the disposable supervised pilot.
// Never expose this process, its keys, or the private directory to agent code.
import {createInterface} from 'node:readline';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {mkdir,readFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {openWitness,openAnchoredJournal,readAnchoredHistory} from './witness.mjs';
import {verifyJournal} from './core.mjs';
import {publicKeyBytes,evidenceIdentity,writeEvidence} from './evidence.mjs';
import {createRetentionClient} from './retention.mjs';
const root=process.argv[2],exportDir=process.argv[3],retentionConfig=process.argv[4];
const require=(ok,msg)=>{if(!ok)throw Error(msg)};
const st=await lstat(root);
require(st.isDirectory()&&!st.isSymbolicLink()&&(st.mode&0o077)===0,'private audit root required');
const dirs=['primary','replica-a','replica-b','anchor'].map(n=>join(root,n));
for(const d of dirs)await mkdir(d,{mode:0o700});
const writer=generateKeyPairSync('ed25519'),keys=Array.from({length:3},()=>generateKeyPairSync('ed25519'));
const context={ledgerId:randomBytes(16).toString('hex'),verificationKey:writer.publicKey};
const witnesses=keys.map((k,i)=>openWitness({directory:dirs[i+1],...context,inspectorSigningKey:k.privateKey,initialize:true}));
const config={replicas:witnesses.slice(0,2),anchor:witnesses[2],pinnedAnchorKey:keys[2].publicKey};
const journal=await openAnchoredJournal({directory:dirs[0],...context,...config,signingKey:writer.privateKey,initialize:true});
async function verifyAll(){
 const raw=await readFile(join(dirs[0],'journal.ndjson'),'utf8');
 require(!raw.length||raw.endsWith('\n'),'incomplete primary');
 const records=raw.length?raw.trimEnd().split('\n').map(s=>JSON.parse(s)):[];
 const local=verifyJournal(records,context),remote=readAnchoredHistory(config,context);
 require(local.head===remote.checkpoint.head&&local.sequence===remote.checkpoint.sequence,'primary and witness disagreement');
 return local;
}
const snapshot=async state=>{
 const h=readAnchoredHistory(config,context);
 return {format:'g-audit-evidence-0.1',ledgerId:context.ledgerId,sequence:state.sequence,head:state.head,writerKey:publicKeyBytes(writer.publicKey),witnesses:witnesses.map((w,i)=>({publicKey:publicKeyBytes(keys[i].publicKey),checkpoint:w.snapshot().checkpoint})),records:h.records};
};
let retain=null;
if(retentionConfig){
 const c=JSON.parse(await readFile(retentionConfig,'utf8'));
 retain=createRetentionClient({url:c.url,ca:await readFile(c.ca),cert:await readFile(c.cert),key:await readFile(c.key),receiptPublicKey:await readFile(c.receiptPublicKey)});
 await retain(await snapshot(await verifyAll()));
}
const send=x=>process.stdout.write(JSON.stringify(x)+'\n');
const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
send({ready:true,ledgerId:context.ledgerId});
let complete=false;
try{
 for await(const line of rl){
  require(Buffer.byteLength(line)<=1024,'audit frame too large');
  const msg=JSON.parse(line);
  if(msg.type==='finish'){
   require(Object.keys(msg).length===1,'invalid finish');
   const state=await verifyAll();
   if(exportDir){
    const s=await lstat(exportDir);
    require(s.isDirectory()&&!s.isSymbolicLink()&&(s.mode&0o077)===0,'private evidence directory required');
    const h=readAnchoredHistory(config,context);
    const evidence={format:'g-audit-evidence-0.1',ledgerId:context.ledgerId,sequence:state.sequence,head:state.head,writerKey:publicKeyBytes(writer.publicKey),witnesses:witnesses.map((w,i)=>({publicKey:publicKeyBytes(keys[i].publicKey),checkpoint:w.snapshot().checkpoint})),records:h.records};
    await writeEvidence(exportDir,evidence,evidenceIdentity(evidence));
   }
   await journal.close();
   witnesses.forEach(w=>w.close());
   complete=true;
   send({finished:true,sequence:state.sequence,head:state.head});
   break;
  }
  require(msg.type==='append'&&Object.keys(msg).length===2,'invalid audit request');
  await verifyAll();
  const r=await journal.append(msg.operation);
  const state=await verifyAll();
  require(state.sequence===r.sequence&&state.head===r.hash,'audit receipt mismatch');
  if(retain)await retain(await snapshot(state));
  send({record:r,anchoredThrough:state.sequence,retainedThrough:retain?state.sequence:null});
 }
 require(complete,'audit client disconnected before finish');
}catch(e){
 process.stderr.write('G_AUDIT_FAILED '+String(e.message).slice(0,200)+'\n');
 process.exitCode=1;
 // Do not acknowledge or silently recover a poisoned journal.
 rl.close();
}
