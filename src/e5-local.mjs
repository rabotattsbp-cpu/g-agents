import {spawnSync} from "node:child_process";
import {isAbsolute} from "node:path";
import {fileURLToPath} from "node:url";
const worker=fileURLToPath(new URL("./e5-worker.py",import.meta.url));
export const E5_REVISION="fd1525a9fd15316a2d503bf26ab031a61d056e98";
const need=(ok,m)=>{if(!ok)throw Error(m)};
const dense=(v,n)=>Array.isArray(v)&&v.length<=n&&Array.from({length:v.length},(_,i)=>Object.hasOwn(v,i)).every(Boolean);
export function createLocalE5Encoder({python,root,maxBatches=24,timeoutMs=45000}){
 need(typeof python==="string"&&isAbsolute(python)&&typeof root==="string"&&isAbsolute(root)&&Number.isSafeInteger(maxBatches)&&maxBatches>=1&&maxBatches<=32&&Number.isSafeInteger(timeoutMs)&&timeoutMs>=1000&&timeoutMs<=90000,"invalid local E5 configuration");
 let calls=0,stopped=false;
 return Object.freeze({model:"intfloat/multilingual-e5-small",revision:E5_REVISION,
  async encode(input){
   need(!stopped&&calls<maxBatches&&dense(input,16)&&input.length>0&&input.every(t=>typeof t==="string"&&/^(query|passage): .+/s.test(t)&&t.isWellFormed()&&Buffer.byteLength(t)<=1024&&!/[\x00-\x1f\x7f-\x9f\p{Cf}]/u.test(t)),"invalid or exhausted local E5 request");
   calls++;
   const p=spawnSync(python,["-I",worker,root],{input:JSON.stringify(input),encoding:"utf8",timeout:timeoutMs,maxBuffer:512*1024,shell:false,env:{LANG:"C.UTF-8",HF_HUB_OFFLINE:"1",TRANSFORMERS_OFFLINE:"1",TOKENIZERS_PARALLELISM:"false",OMP_NUM_THREADS:"2"}});
   if(p.error||p.status!==0){stopped=true;throw Error("local E5 inference failed")}
   try{
    const v=JSON.parse(p.stdout);
    need(dense(v,16)&&v.length===input.length&&v.every(row=>dense(row,384)&&row.length===384&&row.every(x=>typeof x==="number"&&Number.isFinite(x))&&Math.abs(Math.hypot(...row)-1)<1e-4),"invalid local E5 output");
    return v;
   }catch{stopped=true;throw Error("invalid local E5 output")}
  },
  status:()=>Object.freeze({calls,remaining:maxBatches-calls,stopped,paidCalls:0})
 });
}
