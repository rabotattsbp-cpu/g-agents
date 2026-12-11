// Test harness only. A fresh loopback gateway never inherits provider credentials.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const cwd=fileURLToPath(new URL('../neural_router/',import.meta.url));
const python=String.raw`
import os,sys
from http.server import ThreadingHTTPServer
from router import Router, Ledger, OVH
from server import handler
mode=os.environ['AC02_MODE']
if mode not in ('fixture','anonymous-live'): raise SystemExit(2)
ledger=Ledger(os.environ['AC02_DB'])
env={OVH.enable_env:'1'}
if mode=='fixture':
    def transport(p,key,payload):
        assert p==OVH and key=='' and payload['model']==OVH.model
        return {'model':p.model,'choices':[{'message':{'content':'24'},'finish_reason':'stop'}],'usage':{'total_tokens':50}}
    router=Router(ledger,env,transport)
else:
    router=Router(ledger,env)
server=ThreadingHTTPServer(('127.0.0.1',0),handler(router,os.environ['AC02_TOKEN']))
print(server.server_address[1],flush=True)
server.serve_forever()
`;
export async function startRouter(mode='fixture'){
 if(!['fixture','anonymous-live'].includes(mode))throw Error('invalid test mode');
 const temp=await mkdtemp(join(tmpdir(),'g-ac02-')),token=randomBytes(32).toString('hex');
 const child=spawn('python3',['-u','-c',python],{cwd,env:{PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C.UTF-8',AC02_MODE:mode,AC02_DB:join(temp,'quota.sqlite3'),AC02_TOKEN:token},stdio:['ignore','pipe','pipe'],shell:false});
 let closed=false;const done=new Promise(resolve=>{child.once('close',()=>{closed=true;resolve()});child.once('error',()=>resolve())});
 async function close(){if(!closed)child.kill('SIGKILL');await done;await rm(temp,{recursive:true,force:true})}
 child.stderr.resume(); // No raw prompt or credential logging.
 try{
  const port=await new Promise((resolve,reject)=>{
   let buffer='';const timer=setTimeout(()=>reject(Error('router startup timeout')),5000);
   function fail(){clearTimeout(timer);reject(Error('router startup failed'))}
   child.once('error',fail);child.once('close',fail);
   child.stdout.on('data',chunk=>{buffer+=chunk.toString();if(buffer.length>32){fail();return}if(buffer.includes('\n')){clearTimeout(timer);const p=Number(buffer.trim());if(!Number.isSafeInteger(p)||p<1||p>65535){fail();return}resolve(p)}});
  });
  return Object.freeze({port,token,close});
 }catch(e){await close();throw e}
}
