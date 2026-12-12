import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createWarmTrialRunner} from '../src/warm-trial-runner.mjs';
const cwd=fileURLToPath(new URL('../neural_router/',import.meta.url));
export const MANIFESTS=Object.freeze({
 'qwen2.5-coder:1.5b':'d7372fd828518a4d38b1eb196c673c31a85f2ed302b3d1e406c4c2d1b64a0668',
 'qwen3:4b-instruct':'0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0'
});
function python(code,input=''){
 const p=spawnSync('/usr/bin/python3',['-c',code],{cwd,input,encoding:'utf8',timeout:5000,maxBuffer:16384,env:{LANG:'C.UTF-8'}});
 if(p.status!==0||p.error)throw Error('offline scorer unavailable');
 return JSON.parse(p.stdout);
}
export function suite(){
 return python('import json; from quality_benchmark import PROMPT,SUITE_SHA,CASES; print(json.dumps({"prompt":PROMPT,"suite_sha256":SUITE_SHA,"tasks":len(CASES)}))');
}
export function grade(text){
 return python('import sys,json; from quality_benchmark import score; print(json.dumps(score(sys.stdin.read())))',text);
}
export async function evaluate({runner,model,manifest,candidateSha}){
 assert.ok(Object.hasOwn(MANIFESTS,model)&&MANIFESTS[model]===manifest);
 assert.match(candidateSha,/^[a-f0-9]{40}$/);
 const s=suite();assert.equal(s.tasks,12);
 const task=('For this synthetic exercise, put the exact JSON answer object inside the summary string. '+s.prompt).replace(/\s+/g,' ');
 const report={candidateSha,model,manifest,suite_sha256:s.suite_sha256,tasks:s.tasks,score:null,results:null,status:'not_run',source:'offline_local_cpu',calls:0};
 const start=performance.now();
 try{
  const result=await runner.propose('Developer',task);
  if(result.model!==model||result.role!=='Developer'||result.kind!=='untrusted-proposal')throw Error('unverified response');
  const budget=runner.status();
  if(budget.attempted!==1||budget.generatedTokens!==result.generatedTokens||budget.promptTokens!==result.promptTokens)throw Error('unverified accounting');
  const marks=grade(result.summary);
  report.generatedTokens=result.generatedTokens;report.promptTokens=result.promptTokens;
  if(marks===null)report.status='invalid_format';
  else {report.status='scored';report.score=Object.values(marks).filter(Boolean).length;report.results=marks;}
 }catch{report.status='unavailable_or_unverified'}
 finally{report.calls=runner.status().attempted;report.elapsedMs=Math.round(performance.now()-start);runner.stop()}
 return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [model,manifest,output]=process.argv.slice(2);
 const runner=createWarmTrialRunner({model,maxCalls:1,maxTokens:256,contextTokens:2048,timeoutMs:120000});
 const result=await evaluate({runner,model,manifest,candidateSha:process.env.G_CANDIDATE_SHA});
 writeFileSync(output,JSON.stringify(result),{flag:'wx',mode:0o600});
 // A measured wrong answer is not infrastructure success disguised as high quality.
 if(result.status!=='scored')process.exitCode=2;
}
