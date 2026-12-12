// Trusted retention service. Acknowledgements follow verified, durable publication.
// Deploy outside the writer's failure/administrative domain; local CI is only a simulation.
import {createPrivateKey,createPublicKey,randomBytes,sign,verify} from 'node:crypto';
import {open,lstat,readdir,readFile,link,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer,request} from 'node:https';
import {evidenceIdentity,verifyEvidence} from './evidence.mjs';
const need=(v,m)=>{if(!v)throw Error(m)};
const MAX=2*1024*1024;
const encoded=x=>Buffer.from(JSON.stringify(x));
const canonical=x=>JSON.stringify([x.ledgerId,x.sequence,x.head,x.writerFingerprint,x.witnessFingerprints]);
const receiptBytes=(nonce,id)=>encoded(['G-AUDIT-RETENTION-0.1',nonce,canonical(id)]);
const filename=n=>'checkpoint-'+String(n).padStart(16,'0')+'.json';
function verifyNext(e,prior){
 const id=evidenceIdentity(e);
 verifyEvidence(e,id);
 if(!prior)need(id.sequence===0,'genesis required');
 else{
  const p=evidenceIdentity(prior);
  need(id.ledgerId===p.ledgerId&&id.writerFingerprint===p.writerFingerprint&&JSON.stringify(id.witnessFingerprints)===JSON.stringify(p.witnessFingerprints),'retention identity changed');
  need(id.sequence===p.sequence+1&&e.records[p.sequence].previousHash===p.head,'retention sequence or history mismatch');
 }
 return id;
}
export async function openRetention(directory,{initialize=false}={}){
 const root=await lstat(directory);
 need(root.isDirectory()&&!root.isSymbolicLink()&&(root.mode&0o077)===0,'private retention directory required');
 const check=async()=>{const s=await lstat(directory);need(s.isDirectory()&&s.dev===root.dev&&s.ino===root.ino&&(s.mode&0o077)===0,'retention directory replaced')};
 const names=(await readdir(directory)).sort();
 let previous=null,failed=false,active=false;
 if(initialize)need(names.length===0,'refuse retention reinitialization');
 else{
  need(names.length>0,'missing retained history');
  for(const name of names){
   need(name===filename(previous?previous.sequence+1:0),'retention gap or unfinished write');
   const p=join(directory,name),s=await lstat(p);
   need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&(s.mode&0o077)===0&&s.size<=MAX,'invalid retained file');
   const e=JSON.parse(await readFile(p,'utf8'));verifyNext(e,previous);previous=e;
  }
 }
 return Object.freeze({
  async append(e){
   need(!active&&!failed,'retention unavailable or busy');active=true;
   let tmp;
   try{
    await check();
    const id=verifyNext(e,previous),bytes=encoded(e);
    need(bytes.length<=MAX,'evidence too large for pilot');
    tmp=join(directory,'.pending-'+randomBytes(12).toString('hex'));
    const f=await open(tmp,'wx',0o600);
    try{await f.writeFile(bytes);await f.sync()}finally{await f.close()}
    await link(tmp,join(directory,filename(id.sequence)));await unlink(tmp);tmp=undefined;
    const d=await open(directory,'r');try{await d.sync()}finally{await d.close()}
    await check();
    previous=structuredClone(e);
    return id;
   }catch(e){failed=true;throw e}
   finally{active=false}
  },
  latest(){return previous&&structuredClone(previous)}
 });
}
async function collect(stream,limit=MAX){
 const chunks=[];let size=0;
 for await(const b of stream){size+=b.length;need(size<=limit,'retention frame too large');chunks.push(b)}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export async function serveRetention({directory,initialize,cert,key,clientCA,receiptPrivateKey,host='127.0.0.1',port=0}){
 const store=await openRetention(directory,{initialize});
 const signer=createPrivateKey(receiptPrivateKey);
 need(signer.asymmetricKeyType==='ed25519','Ed25519 receiver key required');
 const server=createServer({cert,key,ca:clientCA,requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3'},async(req,res)=>{
  try{
   need(req.socket.authorized&&req.method==='POST'&&req.url==='/checkpoint','unauthorized retention request');
   const msg=await collect(req);
   need(msg&&Object.keys(msg).length===2&&typeof msg.nonce==='string'&&/^[a-f0-9]{64}$/.test(msg.nonce),'invalid retention request');
   const identity=await store.append(msg.evidence);
   const signature=sign(null,receiptBytes(msg.nonce,identity),signer).toString('base64url');
   res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({nonce:msg.nonce,identity,signature}));
  }catch{res.writeHead(409);res.end('{}')}
 });
 server.requestTimeout=10000;
 server.headersTimeout=5000;
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve)});
 return {server,store,port:server.address().port};
}
export function createRetentionClient({url,ca,cert,key,receiptPublicKey}){
 const endpoint=new URL(url);
 need(endpoint.protocol==='https:'&&endpoint.pathname==='/checkpoint'&&!endpoint.username&&!endpoint.password&&!endpoint.search&&!endpoint.hash,'invalid retention endpoint');
 const pinned=createPublicKey(receiptPublicKey);
 need(pinned.asymmetricKeyType==='ed25519','pinned receiver key required');
 let failed=false;
 return async evidence=>{
  need(!failed,'retention client unavailable');
  const nonce=randomBytes(32).toString('hex'),identity=evidenceIdentity(evidence);
  try{
   verifyEvidence(evidence,identity);
   const body=encoded({nonce,evidence});need(body.length<=MAX,'retention frame too large');
   const ack=await new Promise((resolve,reject)=>{
    const req=request(endpoint,{method:'POST',ca,cert,key,rejectUnauthorized:true,minVersion:'TLSv1.3',agent:false,headers:{'content-type':'application/json','content-length':body.length}},async res=>{
     try{need(res.statusCode===200,'retention refused checkpoint');resolve(await collect(res,8192))}catch(e){res.destroy();reject(e)}
    });
    const timer=setTimeout(()=>req.destroy(Error('retention timeout')),8000);
    req.once('close',()=>clearTimeout(timer));req.once('error',reject);req.end(body);
   });
   need(ack.nonce===nonce&&canonical(ack.identity)===canonical(identity)&&typeof ack.signature==='string'&&verify(null,receiptBytes(nonce,identity),pinned,Buffer.from(ack.signature,'base64url')),'invalid signed retention receipt');
   return identity;
  }catch(e){failed=true;throw e}
 };
}
