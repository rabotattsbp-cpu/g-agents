import {createHash} from "node:crypto";
import {provePolynomial} from "./polynomial-proof.mjs";
const hash=s=>createHash("sha256").update(s).digest("hex");
const messages=Object.freeze({
 "expression outside grammar":"OUTSIDE_GRAMMAR","expression nesting limit":"NESTING_LIMIT","missing parenthesis":"PARENTHESIS","invalid operand":"INVALID_OPERAND","unexpected token":"UNEXPECTED_TOKEN","outside polynomial subset":"OUTSIDE_POLYNOMIAL","degree limit":"DEGREE_LIMIT","unsafe integer intermediate":"UNSAFE_INTEGER","proof nesting limit":"PROOF_NESTING","proof parenthesis":"PROOF_PARENTHESIS","proof operand":"PROOF_OPERAND","proof trailing token":"PROOF_TRAILING"
});
export const repairInstruction=" Use only a, b, decimal integers, parentheses and single-character operators + - *. Do not use exponentiation (including **), division or modulo. Write a square by multiplying the same parenthesized expression by itself. Use explicit multiplication, no adjacent operands. Return only the expression.";
export function diagnoseProposal(p,model,reference){
 if(p?.model!==model||p.role!=="Developer"||p.kind!=="untrusted-expression"||typeof p.summary!=="string")return Object.freeze({status:"MODEL_REJECTED",reason:"PROPOSAL_IDENTITY",hash:null,proof:null});
 const s=p.summary;
 if(Buffer.byteLength(s)>128)return Object.freeze({status:"PROOF_REJECTED",reason:"SIZE_LIMIT",hash:null,proof:null});
 const digest=hash(s);
 try{
  const proof=provePolynomial(s,reference);
  return Object.freeze({status:proof.equivalent?"PROVED":"FORMAL_MISMATCH",reason:proof.equivalent?"NONE":"COEFFICIENT_MISMATCH",hash:digest,proof});
 }catch(e){
  const reason=s.includes("**")?"EXPONENTIATION":/[/%]/.test(s)?"DIVISION_OR_MODULO":Object.hasOwn(messages,e.message)?messages[e.message]:"PROOF_ERROR";
  return Object.freeze({status:"PROOF_REJECTED",reason,hash:digest,proof:null});
 }
}
