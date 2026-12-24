// Accepted functions that cover every construct, with contracts. New ones go at the end of SOURCE and of
// EXAMPLES: the hashed obligations of m1-programs.json hold positions in SOURCE.
import type { Example } from './lowered.ts';

export const SOURCE = `
export function abs(x: bigint): bigint { return x < 0n ? -x : x; }
export function guarded(a: bigint, b: bigint): bigint {
  if (b === 0n) { return 0n; }
  return a / b;
}
export function remainders(a: bigint, b: bigint): bigint {
  const q = b !== 0n ? a / b % b : 0n;
  if (b !== 0n && a % b > 0n || a >= b) { return q; }
  return a * q - b;
}
export function shadow(x: bigint): bigint {
  let r = x;
  { let r = 5n; r = r + 1n; }
  return r;
}
export function assigned(x: bigint, p: boolean): bigint {
  x = x + 1n;
  if (!p) return x; else if (x <= 0n) { x = -x; }
  return x;
}
export function booleans(a: boolean, b: boolean): boolean {
  const c = true, d = false;
  return !(a && b) === (a || c) && d !== b;
}
export function assume(inhale: bigint, domain: boolean, method: bigint): bigint {
  const assert = inhale, forall = domain, label = method;
  return forall ? assert : label;
}
export function constant(): bigint { return 12n; }
export function numberAbs(x: number): number { return x < 0 ? -x : x; }
export function numberStatements(a: number, b: number, p: boolean): number {
  let r = a + b;
  { let r = a - b; r = r * 2; }
  r = r / a;
  if (a <= b) { return r; } else if (a > b && a >= 1) { return 0.5; }
  if (a === b || a !== b) { a = p ? -a : b; }
  return a;
}
export function numberMixed(n: bigint, rate: number): number {
  if (n / 2n > 5n) { return rate / 2; }
  return rate;
}
export function numberLocal(x: bigint): bigint { const y = 1.5; return x; }
export function numberClause(x: bigint): bigint { return x; }
`;

export const EXAMPLES: Example[] = [
  { symbol: 'abs', ensures: ['result >= 0n', 'result === x || result === -x'] },
  { symbol: 'guarded', requires: ['a / 1n === a'], ensures: ['b === 0n || result === a / b', 'b !== 0n || result === 0n'] },
  { symbol: 'remainders', requires: ['b > 0n'], ensures: ['old(a % b) < b'] },
  { symbol: 'shadow', ensures: ['result === x'] },
  { symbol: 'assigned', ensures: ['result === old(x) + 1n'] },
  { symbol: 'booleans', ensures: ['result === result'] },
  { symbol: 'assume', requires: ['domain'], ensures: ['result === inhale'] },
  { symbol: 'constant' },
  { symbol: 'numberAbs', ensures: ['x !== x || result >= 0'] },
  { symbol: 'numberStatements', requires: ['a === a && b < 1e400'], ensures: ['result === result || result !== result'] },
  { symbol: 'numberMixed', requires: ['rate >= 0'], ensures: ['n > 0n || result === rate / 2 || result === rate'] },
  { symbol: 'numberLocal', requires: ['x > 0n'], ensures: ['result === x'] },
  { symbol: 'numberClause', requires: ['0.1 < 0.2'], ensures: ['result === x'] },
];
