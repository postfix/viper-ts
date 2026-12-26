// The comparisons of lengths that are written on integers (doc/viper-ts-strings-design.md, "`.length` and
// concatenation"). Each side is an integer that binary64 holds exactly, or an integral constant, so the
// comparison of the two numbers has the value of the comparison of the two integers.
import type { Expression } from './ir.ts';

const COMPARISONS = new Set(['===', '!==', '<', '<=', '>', '>=']);

/** The exact integer of a finite integral number constant; -0 is 0. Undefined for any other expression. */
export function integralConstant(e: Expression): bigint | undefined {
  if (e.type !== 'number') return undefined;
  if (e.kind === 'literal') return Number.isInteger(e.value) ? BigInt(e.value as number) : undefined;
  if (e.kind !== 'unary' || e.operator !== '-') return undefined;
  const found = integralConstant(e.operand);
  return found === undefined ? undefined : -found;
}

/** `.length` of a string or of an array. */
export const isLength = (e: Expression): e is Extract<Expression, { kind: 'length' | 'array-length' }> =>
  e.kind === 'length' || e.kind === 'array-length';

/** Whether `e` compares a length with a length or with an integral constant. */
export function comparesLengths(e: Expression): boolean {
  if (e.kind !== 'binary' || !COMPARISONS.has(e.operator)) return false;
  const sides = [e.left, e.right];
  return sides.some(isLength) && sides.every((side) => isLength(side) || integralConstant(side) !== undefined);
}
