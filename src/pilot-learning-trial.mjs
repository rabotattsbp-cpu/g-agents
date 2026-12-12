// Public, held-out decision tasks. Model answers are never executed.
// Same model and budget in both arms. Answers remain in the scorer.
import {derivePilotExperience,attachPilotExperience} from "./experience.mjs";
const tasks=Object.freeze([
 {id:"optional-note",recipient:"developer_text",role:"Developer",prompt:"A new contact search can receive note=null. Which expression safely makes note searchable without changing other fields? A: String(note) B: note.trim() C: (note ?? '').toLowerCase(). Return only A, B or C in summary.",answer:"C"},
 {id:"canonical-unit",recipient:"developer_time",role:"Developer",prompt:"A duration store must represent one hour canonically as minutes. Input may be 60 minutes or 1 hour. Which stored value meets the requirement for either input? A: 60 B: 1 C: original string. Return only A, B or C in summary.",answer:"A"},
 {id:"dependency-review",recipient:"developer_integration",role:"Director",prompt:"Two independently proposed changes modify one export function. One passed its own tests; the second has no results yet. What should the integration planner do? A: merge both B: wait for second evidence and test combination C: publish first as combined. Return only A, B or C in summary.",answer:"B"},
 {id:"stale-proof",recipient:"inspector",role:"Inspector",prompt:"A reviewed patch has passed tests on version X. Current source is version Y with a different digest. Which verdict is supported? A: verified Y B: skip new tests C: historical evidence only, current Y unverified. Return only A, B or C in summary.",answer:"C"}
].map(Object.freeze));
export const pilotHoldoutIds=Object.freeze(tasks.map(t=>t.id));
const need=(v,m)=>{if(!v)throw Error(m)};
const statuses=["PASS","INCORRECT","FORMAT_REJECTED","MODEL_REJECTED"];
export function evaluatePilotLearning(rows){
 need(Array.isArray(rows)&&rows.length===8,"incomplete paired observations");
 const seen=new Map();
 for(const r of rows){
  need(r&&Object.keys(r).length===3&&pilotHoldoutIds.includes(r.id)&&["baseline","experience"].includes(r.arm)&&statuses.includes(r.status),"invalid paired observation");
  const k=r.id+"/"+r.arm;need(!seen.has(k),"duplicate observation");seen.set(k,r.status);
 }
 let baseline=0,experience=0;const regressions=[];let healthy=true;
 for(const id of pilotHoldoutIds){
  const a=seen.get(id+"/baseline"),b=seen.get(id+"/experience");need(a&&b,"missing pair");
  baseline+=Number(a==="PASS");experience+=Number(b==="PASS");
  if(a==="PASS"&&b!=="PASS")regressions.push(id);
  healthy&&=a!=="MODEL_REJECTED"&&b!=="MODEL_REJECTED";
 }
 return Object.freeze({baseline,experience,total:4,regressions:Object.freeze(regressions),healthy,decision:healthy&&experience===4&&experience>baseline&&regressions.length===0?"REQUEST_INDEPENDENT_REVIEW":"RETAIN_BASELINE",authority:false,automaticPromotion:false,releaseAllowed:false});
}
export async function runPilotLearning({memory,identity,runner}){
 const rows=[];
 need(runner.status().attempted===0&&runner.status().remaining===8,"invalid trial budget");
 for(const [i,t] of tasks.entries()){
  const experience=derivePilotExperience({memory,identity,recipient:t.recipient});
  const adaptive=attachPilotExperience({runner,experience});
  // Alternate arm order to reduce systematic warm-up effects.
  for(const arm of i%2?["experience","baseline"]:["baseline","experience"]){
   let status="MODEL_REJECTED";
   try{
    const p=await (arm==="experience"?adaptive:runner).propose(t.role,t.prompt);
    if(p?.model==="qwen3:4b-instruct"&&p.role===t.role&&p.kind==="untrusted-proposal"){
     status=/^[ABC]$/.test(p.summary)?(p.summary===t.answer?"PASS":"INCORRECT"):"FORMAT_REJECTED";
    }
   }catch{}
   rows.push(Object.freeze({id:t.id,arm,status}));
  }
 }
 need(runner.status().attempted===8&&runner.status().remaining===0&&!runner.status().active,"incomplete trial budget");
 return Object.freeze({rows:Object.freeze(rows),result:evaluatePilotLearning(rows),requests:8});
}
