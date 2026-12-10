import assert from "node:assert/strict";
import {createSandbox} from "../src/sandbox.mjs";
const s=createSandbox();
const cases=[
 ["arithmetic",'console.log(2+3)',r=>r.ok&&r.stdout.trim()==="5"],
 ["failed assertion",'import assert from "node:assert/strict";assert.equal(1,2)',r=>!r.ok&&r.exitCode===1],
 ["no host secret or workspace",'import fs from "node:fs";if(process.env.G_TEST_SECRET||fs.existsSync("/github/workspace")||fs.existsSync("/var/run/docker.sock"))throw Error("boundary");console.log("isolated")',r=>r.ok&&r.stdout.trim()==="isolated"],
 ["non-root and read-only root",'import fs from "node:fs";if(process.getuid()===0)throw Error("root");try{fs.writeFileSync("/blocked","x");throw Error("writable")}catch(e){if(!["EACCES","EROFS"].includes(e.code))throw e}console.log("restricted")',r=>r.ok&&r.stdout.trim()==="restricted"],
 ["network blocked",'import fs from "node:fs";import net from "node:net";if(fs.readdirSync("/sys/class/net").some(x=>x!=="lo"))throw Error("network interface");await new Promise((resolve,reject)=>{const c=net.connect(80,"192.0.2.1");c.once("connect",()=>{c.destroy();reject(Error("network reachable"))});c.once("error",resolve);c.setTimeout(500,()=>{c.destroy();reject(Error("unexpected timeout"))})});console.log("offline")',r=>r.ok&&r.stdout.trim()==="offline"],
 ["capabilities and no-new-privileges",'import fs from "node:fs";const status=fs.readFileSync("/proc/self/status","utf8");if(!/^CapEff:\\s+0+$/m.test(status)||!/^NoNewPrivs:\\s+1$/m.test(status))throw Error("privileges");console.log("restricted")',r=>r.ok&&r.stdout.trim()==="restricted"],
 ["cgroup resource limits",'import fs from "node:fs";const read=n=>fs.readFileSync("/sys/fs/cgroup/"+n,"utf8").trim();const [quota,period]=read("cpu.max").split(" ").map(Number);if(read("memory.max")!=="134217728"||read("memory.swap.max")!=="0"||read("pids.max")!=="32"||quota/period!==0.5)throw Error("resource limits");console.log("bounded")',r=>r.ok&&r.stdout.trim()==="bounded"],
 ["tmpfs quota",'import fs from "node:fs";const s=fs.statfsSync("/tmp");if(s.bsize*s.blocks!==8388608)throw Error("tmpfs quota");console.log("8MiB")',r=>r.ok&&r.stdout.trim()==="8MiB"],
 ["bounded temp",'import fs from "node:fs";fs.writeFileSync("/tmp/test","ok");console.log(fs.readFileSync("/tmp/test","utf8"))',r=>r.ok&&r.stdout.trim()==="ok"],
 ["fresh filesystem",'import fs from "node:fs";if(fs.existsSync("/tmp/test"))throw Error("persisted");console.log("fresh")',r=>r.ok&&r.stdout.trim()==="fresh"],
 ["timeout",'while(true){}',r=>!r.ok&&r.reason==="timeout",{timeoutMs:3000}],
 ["output cap",'while(true)console.log("x".repeat(1024))',r=>!r.ok&&r.reason==="output_limit",{timeoutMs:10000,outputBytes:1024}]
];
process.env.G_TEST_SECRET="synthetic-canary";
for(const [name,code,check,limits] of cases){
 const r=await s.run(code,limits??{timeoutMs:10000});
 assert.ok(check(r),name+" failed: "+JSON.stringify({exitCode:r.exitCode,reason:r.reason,stdout:r.stdout.slice(0,200),stderr:r.stderr.slice(0,200)}));
 console.log("SANDBOX PASS "+name);
}
assert.equal(s.status().disabled,false);
console.log("SANDBOX_SUITE PASS "+cases.length+"/"+cases.length);
