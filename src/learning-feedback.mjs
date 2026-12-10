// Fixed, non-answer-bearing feedback. Never pass model text or reference to a retry.
const rules=Object.freeze({
 EXPONENTIATION:"Express squares with explicit multiplication, not **. Preserve all coefficients, signs and operation order.",
 DIVISION_OR_MODULO:"Use only addition, subtraction and multiplication. Do not divide or take a remainder.",
 DEGREE_LIMIT:"Recheck the order of operations. The result must be at most quadratic; do not introduce an extra factor or square.",
 COEFFICIENT_MISMATCH:"Re-read the requirement one operation at a time. Check signs, constants, coefficients and parentheses. Use explicit multiplication.",
 INVALID_OPERAND:"Use only a, b, integers, parentheses and + - *. Write multiplication explicitly.",
 UNEXPECTED_TOKEN:"Use explicit multiplication and balanced parentheses; no adjacent operands.",
 PARENTHESIS:"Balance every opening and closing parenthesis.",
 OUTSIDE_GRAMMAR:"Return only a polynomial expression using a, b, integers, parentheses and + - *."
});
export function repairFeedback(diagnostic){
 if(!diagnostic||!["FORMAL_MISMATCH","PROOF_REJECTED"].includes(diagnostic.status)||!Object.hasOwn(rules,diagnostic.reason))return null;
 return rules[diagnostic.reason];
}
