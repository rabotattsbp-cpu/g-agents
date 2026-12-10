import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {tmpdir} from "node:os";
const worker=fileURLToPath(new URL("./warm-trial-worker.mjs",import.meta.url));
const bounded=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
// One trusted child per request; this is process separation, NOT an OS security sandbox.
export function createWarmTrialRunner({port=11434,maxCalls=3,maxTokens=96,contextTokens=1024,timeoutMs=30000,model="qwen2.5-coder:1.5b"}={}){
 if(!["qwen2.5-coder:1.5b","qwen3:4b-instruct"].includes(model))throw Error("model not allowed");
 if(!bounded(port,1,65535)||!bounded(maxCalls,1,12)||!bounded(maxTokens,16,256)||!bounded(contextTokens,512,4096)||!bounded(timeoutMs,100,120000))throw Error("invalid model budget");
 let attempted=0,active=false,stopped=false,generatedTokens=0,promptTokens=0,killActive=null;
 async function request(role,task,mode="proposal"){
  if(!["Director","Developer","Inspector"].includes(role)||typeof task!=="string"||!task.trim()||Buffer.byteLength(task)>4096||!task.isWellFormed()||/[\x00-\x1f\x7f-\x9f\p{Cf}]/u.test(task))throw Error("invalid role or task");
  if(stopped||attempted>=maxCalls||active)throw Error("model budget stopped, exhausted or busy");
  attempted++;active=true;
  try{
   const output=await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,["--max-old-space-size=64",worker],{cwd:tmpdir(),env:{LANG:"C.UTF-8"},stdio:["pipe","pipe","pipe"],shell:false});
    let failure=null,bytes=0,errBytes=0;const chunks=[],errors=[];
    function stop(reason){failure??=reason;child.kill("SIGKILL")}
    killActive=()=>stop("model cancelled");
    const timer=setTimeout(()=>stop("model timeout"),timeoutMs+1000);
    child.stdout.on("data",b=>{bytes+=b.length;if(bytes>16384)stop("worker output limit");else chunks.push(b)});
    child.stderr.on("data",b=>{errBytes+=b.length;if(errBytes>16384)stop("worker error output limit");else errors.push(b)});
    child.stdin.on("error",()=>stop("worker input failed"));
    child.on("error",()=>{failure??="worker start failed"});
    child.on("close",code=>{clearTimeout(timer);killActive=null;if(failure||code!==0)reject(Error(failure||"model worker failed: "+(Buffer.concat(errors).toString("utf8").match(/^G_WORKER_ERROR (CONFIGURATION|MODE|ENDPOINT|RESPONSE_LIMIT|RESPONSE_SCHEMA|TOKEN_ACCOUNTING|PROPOSAL_SCHEMA|API_JSON|CONTENT_JSON|GENERATION_LIMIT|EXPRESSION_CHARSET|REVIEW_CASE|INVALID_JSON|TIMEOUT|WORKER_ERROR)\n$/)?.[1]??"UNCLASSIFIED")));else try{resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")))}catch{reject(Error("invalid worker output"))}});
    child.stdin.end(JSON.stringify({port,role,task,maxTokens,contextTokens,timeoutMs,mode,model}));
   });
   if(!output||output.model!==model||typeof output.summary!=="string"||!bounded(output.generatedTokens,1,maxTokens)||!bounded(output.promptTokens,0,contextTokens))throw Error("invalid worker accounting");
   generatedTokens+=output.generatedTokens;promptTokens+=output.promptTokens;
   return Object.freeze({...output,role,kind:mode==="expression"?"untrusted-expression":mode==="review"?"untrusted-review-case":"untrusted-proposal"});
  }finally{active=false;killActive=null}
 }
 return Object.freeze({propose:(role,task)=>request(role,task),proposeExpression:task=>request("Developer",task,"expression"),proposeReview:task=>request("Inspector",task,"review"),stop(){stopped=true;killActive?.()},status(){return Object.freeze({attempted,remaining:maxCalls-attempted,active,stopped,generatedTokens,promptTokens,maxRequestedGeneratedTokens:maxCalls*maxTokens})}});
}
