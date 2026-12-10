import {randomUUID} from "node:crypto";
const IMAGE="node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb";
export function buildSandboxRequest(code,{timeoutMs=5000,outputBytes=8192}={}){
 if(typeof code!=="string"||!code.trim()||Buffer.byteLength(code)>16384)throw Error("invalid code size");
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>15000||!Number.isSafeInteger(outputBytes)||outputBytes<256||outputBytes>32768)throw Error("invalid sandbox limits");
 const name="g-code-"+randomUUID();
 const args=["run","--rm","--pull","never","--name",name,"--network","none","--ipc","none","--read-only","--cap-drop","ALL","--security-opt","no-new-privileges","--user","65534:65534","--cpus","0.5","--memory","128m","--memory-swap","128m","--pids-limit","32","--ulimit","nofile=64:64","--ulimit","core=0:0","--log-driver","none","--tmpfs","/tmp:rw,noexec,nosuid,nodev,size=8m","--workdir","/tmp","--entrypoint","node","-i",IMAGE,"--max-old-space-size=32","--input-type=module","-"];
 return Object.freeze({name,args:Object.freeze(args),code,timeoutMs,outputBytes});
}
export const sandboxImage=IMAGE;
