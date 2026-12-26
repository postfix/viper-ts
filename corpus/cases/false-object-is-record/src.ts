export interface C { v: bigint }
export function f(a: C, b: C): boolean { return Object.is(a, b); }
