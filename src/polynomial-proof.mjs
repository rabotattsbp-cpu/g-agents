import {normalizeExpression} from "./code-pipeline.mjs";
const MAX=BigInt(Number.MAX_SAFE_INTEGER),DOMAIN=1000000n;
const need=(v,m)=>{if(!v)throw Error(m)};
const key=(a,b)=>a*3+b;
function bounded(p){
 let total=0n;
 for(const [k,v] of p){
  const a=Math.floor(k/3),b=k%3;
  need(a+b<=2,"degree limit");
  total+=(v<0n?-v:v)*DOMAIN**BigInt(a+b);
  need(total<=MAX,"unsafe integer intermediate");
 }
 return p;
}
function add(p,q,sign=1n){
 const out=new Map(p);
 for(const [k,v] of q){const n=(out.get(k)??0n)+sign*v;if(n===0n)out.delete(k);else out.set(k,n)}
 return bounded(out);
}
function mul(p,q){
 const out=new Map();
 for(const [k,v] of p)for(const [l,w] of q){
  const a=Math.floor(k/3)+Math.floor(l/3),b=k%3+l%3;
  need(a+b<=2,"degree limit");
  const n=key(a,b),c=(out.get(n)??0n)+v*w;if(c===0n)out.delete(n);else out.set(n,c);
 }
 return bounded(out);
}
// Exact BigInt polynomial arithmetic only. No eval, division, modulo or exponentiation.
// Every intermediate is conservatively bounded over integer |a|,|b| <= 1,000,000.
function compile(source){
 const canonical=normalizeExpression(source);
 need(!/[/%]/.test(canonical),"outside polynomial subset");
 const tokens=canonical.match(/[0-9]+|[ab+*()-]/g)??[];let i=0;
 function atom(depth){
  need(depth<=64,"proof nesting limit");
  const t=tokens[i++];
  if(t==="a")return new Map([[3,1n]]);
  if(t==="b")return new Map([[1,1n]]);
  if(/^(0|[1-9][0-9]{0,5})$/.test(t??""))return t==="0"?new Map():new Map([[0,BigInt(t)]]);
  if(t==="+"||t==="-"){const p=atom(depth+1);return t==="+"?p:add(new Map(),p,-1n)}
  if(t==="("){const p=expr(depth+1);need(tokens[i++]===")","proof parenthesis");return p}
  throw Error("proof operand");
 }
 function product(depth){let p=atom(depth);while(tokens[i]==="*"){i++;p=mul(p,atom(depth))}return p}
 function expr(depth){let p=product(depth);while(tokens[i]==="+"||tokens[i]==="-"){const t=tokens[i++];p=add(p,product(depth),t==="+"?1n:-1n)}return p}
 const poly=expr(0);need(i===tokens.length,"proof trailing token");
 return {canonical,poly};
}
export function provePolynomial(source,reference){
 const a=compile(source),b=compile(reference);
 const equivalent=a.poly.size===b.poly.size&&[...a.poly].every(([k,v])=>b.poly.get(k)===v);
 return Object.freeze({canonical:a.canonical,equivalent,domain:1000000,degreeLimit:2,authority:false});
}
