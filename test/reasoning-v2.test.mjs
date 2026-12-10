import test from "node:test";
import assert from "node:assert/strict";
import {provePolynomial} from "../src/polynomial-proof.mjs";
import {runReasoningV2} from "../src/reasoning-v2.mjs";
test("polynomial proof recognizes equivalent expanded/factored forms and rejects known wrong formulas",()=>{
 assert.equal(provePolynomial("4*a*a-4*a*b+b*b","(2*a-b)*(2*a-b)").equivalent,true);
 assert.equal(provePolynomial("a*a-b*b+7","(a+b)*(a-b)+7").equivalent,true);
 assert.equal(provePolynomial("5*a-b","3*(a-b)+2*(a+b)").equivalent,true);
 assert.equal(provePolynomial("a*a-b*b","(a-b)*(a-b)").equivalent,false);
 assert.equal(provePolynomial("a-a","0").equivalent,true);
 assert.equal(provePolynomial("a*b-b*a","0").equivalent,true);
 assert.equal(provePolynomial("-(-a)","a").equivalent,true);
});
test("formal subset rejects division, exponentiation, unsafe intermediate, degree and malformed code",()=>{
 for(const bad of ["a/a","a%b","a**2","a*a*a","999999*a*a","999999*a*a-999999*a*a","a;1","a b","a+","(a+b","a.constructor"])assert.throws(()=>provePolynomial(bad,"a"));
 assert.equal(provePolynomial("a+b","a+b").authority,false);
});
test("formal stress: 1000 distinct wrong constants and invalid syntax never certify",()=>{
 for(let i=1;i<=1000;i++){
  assert.equal(provePolynomial("a+b+"+i,"a+b").equivalent,false);
  assert.throws(()=>provePolynomial("a**"+i,"a"));
 }
});
const model="qwen3:4b-instruct";
const correct=["(2*a-b)*(2*a-b)","(a+b)*(a-b)+7","3*(a-b)+2*(a+b)"];
function fixture({review=true,wrong=false,sandboxWrong=false}={}){
 let attempted=0,proposals=0,runs=0;
 const runner={status:()=>({attempted,remaining:9-attempted,active:false,stopped:false,maxRequestedGeneratedTokens:2304}),
  async proposeExpression(){attempted++;const n=proposals++;return {model,role:"Developer",kind:"untrusted-expression",summary:wrong?"a+b":n%2===0?"a+b":correct[Math.floor(n/2)]}},
  async proposeReview(){attempted++;return {model,role:"Inspector",kind:"untrusted-review-case",summary:review?"-7,3":"invalid"}}
 };
 const sandbox={async run(code){const pairs=JSON.parse(code.match(/^const pairs=(.*?);const f=/)[1]),task=Math.floor(runs++/2);const f=[(a,b)=>(2*a-b)*(2*a-b),(a,b)=>(a+b)*(a-b)+7,(a,b)=>3*(a-b)+2*(a+b)][task]??(()=>0);return {ok:true,exitCode:0,reason:null,stderr:"",stdout:JSON.stringify(pairs.map(([a,b])=>sandboxWrong?0:f(a,b)))}}};
 return {runner,sandbox,count:()=>runs};
}
test("guided repair can recover wrong direct proposal; proof and both sandbox stages required",async()=>{
 const x=fixture(),r=await runReasoningV2({...x,model,pass:1});
 assert.equal(r.direct,0);assert.equal(r.guided,3);assert.equal(r.combined,3);assert.equal(r.requests,9);assert.equal(x.count(),6);assert.equal(r.releaseAllowed,false);
 for(const row of r.rows){assert.equal(row.direct.status,"FORMAL_MISMATCH");assert.equal(row.guided.base.matched,28);assert.equal(row.guided.review.matched,4)}
});
test("wrong proofs never execute, invalid review and failing sandbox cannot be selected",async()=>{
 const a=fixture({wrong:true});assert.equal((await runReasoningV2({...a,model,pass:1})).combined,0);assert.equal(a.count(),0);
 const b=fixture({review:false});assert.equal((await runReasoningV2({...b,model,pass:1})).combined,0);
 const c=fixture({sandboxWrong:true});assert.equal((await runReasoningV2({...c,model,pass:1})).combined,0);
});
