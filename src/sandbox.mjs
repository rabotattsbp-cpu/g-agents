// Experimental trusted Linux/Docker host only. Never expose Docker socket to agents.
import {spawn} from "node:child_process";
import {buildSandboxRequest} from "./sandbox-policy.mjs";
const docker="/usr/bin/docker";
const env={PATH:"/usr/bin:/bin",LANG:"C.UTF-8",HOME:"/tmp",DOCKER_HOST:"unix:///var/run/docker.sock"};
function cleanup(name){
 return new Promise((resolve,reject)=>{
  const p=spawn(docker,["rm","-f",name],{env,stdio:"ignore",shell:false});
  const timer=setTimeout(()=>p.kill("SIGKILL"),5000);
  p.on("error",()=>{clearTimeout(timer);reject(Error("sandbox cleanup unavailable"))});
  p.on("close",()=>{clearTimeout(timer);
   const q=spawn(docker,["inspect",name],{env,stdio:["ignore","ignore","pipe"],shell:false});let err="";
   const deadline=setTimeout(()=>q.kill("SIGKILL"),5000);
   q.stderr.on("data",b=>{if(err.length<4096)err+=b.toString()});
   q.on("error",()=>{clearTimeout(deadline);reject(Error("sandbox cleanup inspection unavailable"))});
   q.on("close",code=>{clearTimeout(deadline);if(code===1&&/No such (object|container)/i.test(err))resolve();else reject(Error("sandbox cleanup not confirmed"))});
  });
 });
}
export function createSandbox(){
 let active=false,disabled=false;
 return Object.freeze({
  async run(code,limits){
   if(active||disabled)throw Error("sandbox busy or disabled");
   const req=buildSandboxRequest(code,limits);active=true;
   try{
    const result=await new Promise((resolve,reject)=>{
     const p=spawn(docker,req.args,{env,stdio:["pipe","pipe","pipe"],shell:false});
     let reason=null,total=0;const out=[],err=[];
     const stop=r=>{if(!reason)reason=r;p.kill("SIGKILL")};
     const timer=setTimeout(()=>stop("timeout"),req.timeoutMs);
     function collect(bucket,b){total+=b.length;if(total>req.outputBytes)stop("output_limit");else bucket.push(b)}
     p.stdout.on("data",b=>collect(out,b));p.stderr.on("data",b=>collect(err,b));
     p.stdin.on("error",()=>{});p.on("error",()=>{reason??="spawn_error"});
     p.on("close",(exitCode)=>{clearTimeout(timer);resolve({exitCode,reason,stdout:Buffer.concat(out).toString("utf8"),stderr:Buffer.concat(err).toString("utf8")})});
     p.stdin.end(req.code);
    });
    try{await cleanup(req.name)}catch(e){disabled=true;throw e}
    // Docker infrastructure errors must never be treated as a completed code test.
    if(result.reason==="spawn_error"||(!result.reason&&[125,126,127,null].includes(result.exitCode))){disabled=true;throw Error("sandbox infrastructure failure")}
    return Object.freeze({...result,ok:result.exitCode===0&&!result.reason});
   }finally{active=false}
  },
  status(){return Object.freeze({active,disabled})}
 });
}
