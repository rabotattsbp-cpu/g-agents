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
 return python('import json; from quality_benchmark import PROMPT,SUITE_SHA,CASES; print(json.dumps({"prompt":PROMPT,"suite_sha256":SUITE_SHA,"tasks":len(CASES),"cases":[{"id":i,"question":q,"type":"integer" if type(v) is int else "word"} for i,_,q,v in CASES]}))');
}
export function grade(text){
 return python('import sys,json; from quality_benchmark import score; print(json.dumps(score(sys.stdin.read())))',text);
}
// The existing worker already enforces a single summary string. Avoid nested JSON
// generation by requesting one primitive at a time; the Python answer key is unchanged.
export function parsePrimitive(text,type){
 if(typeof text!=='string'||text.length>128)return null;
 const value=text.trim();
 if(type==='integer'){
  if(!/^-?(0|[1-9][0-9]*)$/.test(value))return null;
  const n=Number(value);return Number.isSafeInteger(n)?n:null;
 }
 if(type==='word'&&/^[a-z][a-z_]{0,31}$/.test(value))return value;
 return null;
}
export async function evaluate({runner,model,manifest,candidateSha}){
 assert.ok(Object.hasOwn(MANIFESTS,model)&&MANIFESTS[model]===manifest);
 assert.match(candidateSha,/^[a-f0-9]{40}$/);
 const s=suite();assert.equal(s.tasks,12);assert.equal(s.cases.length,s.tasks);
 const report={candidateSha,model,manifest,suite_sha256:s.suite_sha256,protocol:'isolated_primitive_v2',tasks:s.tasks,score:null,results:null,status:'not_run',source:'offline_local_cpu',calls:0,invalidFormat:[],completed:0};
 const start=performance.now(),answers={};let generated=0,prompt=0,attempted=0;
 try{
  for(const item of s.cases){
   const task=('Solve this synthetic task. Put only the '+(item.type==='integer'?'decimal integer':'requested lowercase choice word')+' in the summary string. No explanation, JSON object, quotes or markdown. '+item.question).replace(/\s+/g,' ');
   attempted++;
   const result=await runner.propose('Developer',task);
   if(result.model!==model||result.role!=='Developer'||result.kind!=='untrusted-proposal'||!Number.isSafeInteger(result.generatedTokens)||result.generatedTokens<1||result.generatedTokens>64||!Number.isSafeInteger(result.promptTokens)||result.promptTokens<0||result.promptTokens>1024)throw Error('unverified response');
   generated+=result.generatedTokens;prompt+=result.promptTokens;
   const budget=runner.status();
   if(budget.attempted!==attempted||budget.generatedTokens!==generated||budget.promptTokens!==prompt)throw Error('unverified accounting');
   const value=parsePrimitive(result.summary,item.type);
   if(value===null)report.invalidFormat.push(item.id);
   answers[item.id]=value;
   report.completed++;
  }
  report.generatedTokens=generated;report.promptTokens=prompt;
  const marks=grade(JSON.stringify(answers));
  if(marks===null)report.status='invalid_format';
  else if(report.invalidFormat.length){
   // Do not turn malformed replies into a successful benchmark. Partial
   // correctness is diagnostic only, never a comparable final score.
   report.status='invalid_format';
   report.diagnosticCorrect=Object.values(marks).filter(Boolean).length;
  }else{
   report.status='scored';report.score=Object.values(marks).filter(Boolean).length;report.results=marks;
  }
 }catch{report.status='unavailable_or_unverified'}
 finally{report.calls=runner.status().attempted;report.elapsedMs=Math.round(performance.now()-start);runner.stop()}
 return report;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const [model,manifest,output]=process.argv.slice(2);
 const runner=createWarmTrialRunner({model,maxCalls:12,maxTokens:64,contextTokens:1024,timeoutMs:120000});
 const result=await evaluate({runner,model,manifest,candidateSha:process.env.G_CANDIDATE_SHA});
 writeFileSync(output,JSON.stringify(result),{flag:'wx',mode:0o600});
 // A measured wrong answer is not infrastructure success disguised as high quality.
 if(result.status!=='scored')process.exitCode=2;
}
