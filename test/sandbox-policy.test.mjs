import test from "node:test";
import assert from "node:assert/strict";
import {buildSandboxRequest,sandboxImage} from "../src/sandbox-policy.mjs";
test("sandbox fixed command, network, privileges and resource limits",()=>{
 const r=buildSandboxRequest("console.log(42)");
 for(const flag of ["--rm","--read-only","--cap-drop","--security-opt","--pids-limit","--memory","--memory-swap","--cpus","--tmpfs","--log-driver"])assert.ok(r.args.includes(flag));
 for(const [k,v] of [["--network","none"],["--ipc","none"],["--user","65534:65534"],["--pull","never"],["--entrypoint","node"],["--memory","128m"],["--cpus","0.5"]])assert.equal(r.args[r.args.indexOf(k)+1],v);
 for(const flag of ["--privileged","--volume","-v","--mount","--env","--env-file","--pid","--device"])assert.ok(!r.args.includes(flag));
 assert.equal(r.args.at(-4),sandboxImage);assert.equal(r.args.at(-1),"-");
});
test("code is stdin data only and cannot alter Docker arguments",()=>{
 const code='--privileged; --mount=/host; $(echo bad)';const r=buildSandboxRequest(code);
 assert.equal(r.code,code);assert.ok(!r.args.includes(code));assert.throws(()=>r.args.push("--privileged"));
 assert.notEqual(r.name,buildSandboxRequest(code).name);
});
test("reject invalid limits and oversized source",()=>{
 for(const x of ["",null,"x".repeat(16385)])assert.throws(()=>buildSandboxRequest(x));
 for(const x of [{timeoutMs:0},{timeoutMs:15001},{outputBytes:32769},{outputBytes:1},{timeoutMs:NaN}])assert.throws(()=>buildSandboxRequest("1",x));
});
test("stress: 1000 invalid requests rejected",()=>{for(let i=0;i<1000;i++)assert.throws(()=>buildSandboxRequest("x",{timeoutMs:-i}))});
