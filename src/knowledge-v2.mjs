import {DatabaseSync} from "node:sqlite";
const roles=["Director","Developer","Inspector"];
const stages=[...roles,"BaselineSandbox","ReviewSandbox","ReplaySandbox"];
const modelsAllowed=["smollm2:135m","smollm2:360m","qwen2.5-coder:0.5b","qwen2.5-coder:1.5b"];
const kinds=["firstpass","repaired","failed","blocked"];
const definitions=[
 ["addition","addition","sum","add","сложение","сложить","сумма","прибавить"],
 ["firstpass","firstpass","success","passed","успех","успешно","сразу"],
 ["repaired","repaired","repair","fixed","corrected","исправление","исправить","исправлено","починка"],
 ["failed","failed","failure","incorrect","ошибка","ошибки","неудача","неверно"],
 ["blocked","blocked","rejected","stopped","блокировка","заблокирован","отклонён","отказ"],
 ["Director","director","planner","planning","директор","планирование","планировщик"],
 ["Developer","developer","coding","programmer","разработчик","код","программист"],
 ["Inspector","inspector","reviewer","audit","инспектор","аудит","проверяющий"],
 ["BaselineSandbox","baselinesandbox","baseline","базовый"],
 ["ReviewSandbox","reviewsandbox","review","ревью"],
 ["ReplaySandbox","replaysandbox","replay","повторный","повтор"]
];
const dictionary=new Map(definitions.flatMap((d,i)=>d.slice(1).map(w=>[w,i])));
const concept=new Map(definitions.map((d,i)=>[d[0],i]));
const need=(v,m)=>{if(!v)throw Error(m)};
const exact=(v,ks)=>v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const sha=v=>typeof v==="string"&&v.length===40&&!/[^a-f0-9]/.test(v);
const idOK=v=>typeof v==="string"&&v.length>=1&&v.length<=80&&!/[^A-Za-z0-9_-]/.test(v);
const dense=(a,n)=>Array.isArray(a)&&a.length<=n&&Array.from({length:a.length},(_,i)=>Object.hasOwn(a,i)).every(Boolean);
const freeze=v=>{if(v&&typeof v==="object"){for(const x of Object.values(v))freeze(x);Object.freeze(v)}return v};
const lexicalTokens=s=>s.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
const compareId=(a,b)=>a.id<b.id?-1:a.id>b.id?1:0;
const descriptions={
 firstpass:"addition firstpass success passed",repaired:"addition repaired correction after failure",
 failed:"addition failed incorrect result",blocked:"addition blocked rejected stage"
};
function query(input){
 need(exact(input,["candidateSha","models","text","limit"])&&sha(input.candidateSha)&&exact(input.models,roles)&&roles.every(r=>modelsAllowed.includes(input.models[r]))&&typeof input.text==="string"&&Buffer.byteLength(input.text)<=512&&input.text.trim()&&input.text.isWellFormed()&&!/[\x00-\x1f\x7f-\x9f\p{Cf}]/u.test(input.text)&&Number.isSafeInteger(input.limit)&&input.limit>=1&&input.limit<=8,"invalid knowledge query");
 const tokens=[...new Set(lexicalTokens(input.text))];need(tokens.length>0&&tokens.length<=24&&tokens.every(x=>x.length<=48),"invalid knowledge tokens");
 return {candidateSha:input.candidateSha,models:Object.fromEntries(roles.map(r=>[r,input.models[r]])),tokens,text:input.text,limit:input.limit};
}
function caseData(snapshot){
 need(exact(snapshot,["revision","cases","authority"])&&snapshot.authority===false&&Number.isSafeInteger(snapshot.revision)&&snapshot.revision>=0&&snapshot.revision<=256&&dense(snapshot.cases,256)&&snapshot.cases.length<=snapshot.revision,"invalid knowledge snapshot");
 const ids=new Set();
 return snapshot.cases.map(c=>{
  need(exact(c,["id","kind","stage"])&&idOK(c.id)&&!ids.has(c.id)&&kinds.includes(c.kind)&&(c.kind==="blocked"?stages.includes(c.stage):c.stage===null),"invalid knowledge case");
  ids.add(c.id);return {id:c.id,kind:c.kind,stage:c.stage,text:descriptions[c.kind]+(c.stage?" "+c.stage.toLowerCase():"")};
 });
}
function lexical(cases,tokens){
 const db=new DatabaseSync(":memory:",{allowExtension:false});
 try{
  db.exec("CREATE VIRTUAL TABLE knowledge USING fts5(id UNINDEXED, description, tokenize='unicode61')");
  const insert=db.prepare("INSERT INTO knowledge VALUES (?,?)");for(const c of cases)insert.run(c.id,c.text);
  // Tokens contain only Unicode letters and numbers; no FTS grammar from input.
  return db.prepare("SELECT id FROM knowledge WHERE knowledge MATCH ? ORDER BY rank,id LIMIT 256").all(tokens.map(t=>'"'+t+'"').join(" OR ")).map(x=>x.id);
 }finally{db.close()}
}
function conceptRank(cases,tokens){
 const q=new Set(tokens.filter(t=>dictionary.has(t)).map(t=>dictionary.get(t)));
 if(!q.size)return [];
 const scored=[];
 for(const c of cases){
  const v=new Set([concept.get("addition"),concept.get(c.kind),...(c.stage?[concept.get(c.stage)]:[])]);
  // Explicit category mismatches are excluded; multiple requested outcomes are OR.
  const requestedKinds=[...q].filter(x=>x>=1&&x<=4),requestedStages=[...q].filter(x=>x>=5);
  if(requestedKinds.length&&!requestedKinds.some(x=>v.has(x)))continue;
  if(requestedStages.length&&!requestedStages.some(x=>v.has(x)))continue;
  const overlap=[...q].filter(x=>v.has(x)).length;
  if(overlap)scored.push({id:c.id,score:overlap/Math.sqrt(q.size*v.size)});
 }
 return scored.sort((a,b)=>b.score-a.score||compareId(a,b)).map(x=>x.id);
}
function fuse(lex,sem){
 const scores=new Map();
 for(const [name,rank] of [["lexical",lex],["semantic",sem]])for(let i=0;i<rank.length;i++){
  const id=rank[i],v=scores.get(id)??{id,score:0,lexicalRank:null,semanticRank:null};v.score+=1/(60+i+1);v[name+"Rank"]=i+1;scores.set(id,v);
 }
 return [...scores.values()].sort((a,b)=>b.score-a.score||compareId(a,b));
}
function vector(v){
 need(dense(v,384)&&v.length===384&&v.every(x=>typeof x==="number"&&Number.isFinite(x)&&Math.abs(x)<=100),"invalid embedding vector");
 const norm=Math.hypot(...v);need(norm>0&&Number.isFinite(norm),"invalid embedding norm");return v.map(x=>x/norm);
}
// Optional host-supplied offline E5 implementation; no provider credentials,
// URLs, automatic downloads, model-output authority or network access in this module.
async function neuralRank(cases,q,encoder){
 need(encoder?.model==="intfloat/multilingual-e5-small"&&sha(encoder.revision)&&typeof encoder.encode==="function","invalid local embedding adapter");
 if(!cases.length)return [];
 const inputs=["query: "+q.text,...cases.map(c=>"passage: "+c.text)];
 const out=[];
 for(let i=0;i<inputs.length;i+=16){
  const batch=inputs.slice(i,i+16),response=await encoder.encode(Object.freeze(batch));
  need(dense(response,16)&&response.length===batch.length,"invalid embedding batch");
  out.push(...response.map(vector));
 }
 const first=out[0];return cases.map((c,i)=>({id:c.id,score:first.reduce((s,x,j)=>s+x*out[i+1][j],0)})).filter(x=>x.score>=0.5).sort((a,b)=>b.score-a.score||compareId(a,b)).map(x=>x.id);
}
// Trusted host passes an authenticated Memory V2 adapter. All search results are
// historical observations, never a proof of execution or an approval.
export function createKnowledgeV2({memory}){
 need(memory&&typeof memory.knowledgeCases==="function","trusted memory required");
 async function search(input,{encoder}={}){
  const q=query(input),snapshot=memory.knowledgeCases({candidateSha:q.candidateSha,models:q.models}),cases=caseData(snapshot);
  const revision=snapshot.revision,embeddingRevision=encoder?encoder.revision:null,encoderModel=encoder?encoder.model:null;
  const lex=lexical(cases,q.tokens),sem=encoder?await neuralRank(cases,q,encoder):conceptRank(cases,q.tokens);
  if(encoder){
   // A concurrent import/restore or a changed encoder invalidates the search.
   // Compare the actual scoped cases as well as the revision (revision alone can repeat).
   const fresh=memory.knowledgeCases({candidateSha:q.candidateSha,models:q.models});
   need(fresh.revision===revision&&JSON.stringify(caseData(fresh))===JSON.stringify(cases)&&encoder.revision===embeddingRevision&&encoder.model===encoderModel,"stale knowledge search");
  }
  // For the controlled concept mode, explicit category constraints also apply
  // to the lexical branch, so broad terms cannot bypass category filtering.
  const constrained=q.tokens.some(t=>dictionary.has(t)&&dictionary.get(t)>0);
  const allowed=new Set(sem);
  const lexicalRank=!encoder&&constrained?lex.filter(id=>allowed.has(id)):lex;
  const ranked=fuse(lexicalRank,sem).slice(0,q.limit),byId=new Map(cases.map(c=>[c.id,c]));
  return freeze({revision,mode:encoder?"HYBRID_E5_ADAPTER":"HYBRID_CONCEPT",embeddingRevision,results:ranked.map(x=>({...x,kind:byId.get(x.id).kind,stage:byId.get(x.id).stage})),authority:false,verified:false});
 }
 return Object.freeze({search});
}
