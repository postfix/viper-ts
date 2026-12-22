// Accepted functions that cover every construct of M1, with contracts.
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
];
