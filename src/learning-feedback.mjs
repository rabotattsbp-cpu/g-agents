// Fixed, non-answer-bearing feedback. Never pass model text or reference to a retry.
const rules=Object.freeze({
 EXPONENTIATION:"Express squares with explicit multiplication, not **. Preserve all coefficients, signs and operation order.",
 DIVISION_OR_MODULO:"Use only addition, subtraction and multiplication. Do not divide or take a remainder.",
 DEGREE_LIMIT:"Recheck the order of operations. The result must be at most quadratic; do not introduce an extra factor or square.",
 COEFFICIENT_MISMATCH:"Rebuild from the requirement rather than editing the old expression. Privately translate each operation into a parenthesized subexpression in order. Apply each multiplier to its entire intended operand. Check subtraction direction, constant signs and cross terms. Independently compare the expression against the verbal operations at zero and unit inputs. Return only the expression using explicit multiplication.",
 INVALID_OPERAND:"Use only a, b, integers, parentheses and + - *. Write multiplication explicitly.",
 UNEXPECTED_TOKEN:"Use explicit multiplication and balanced parentheses; no adjacent operands.",
 PARENTHESIS:"Balance every opening and closing parenthesis.",
 OUTSIDE_GRAMMAR:"Return only a polynomial expression using a, b, integers, parentheses and + - *."
});
export function repairFeedback(diagnostic){
 if(!diagnostic||!["FORMAL_MISMATCH","PROOF_REJECTED"].includes(diagnostic.status)||!Object.hasOwn(rules,diagnostic.reason))return null;
 return rules[diagnostic.reason];
}
