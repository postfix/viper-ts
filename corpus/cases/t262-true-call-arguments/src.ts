// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   statements/function/S13.2.1_A6_T1.js
//   types/reference/S8.7_A6.js
export function change(arg1: number, arg2: number): number {
  arg1 = arg1 + 1;
  arg2 = arg2 + 1;
  return arg1;
}

export function addFirst2Second(first: number, second: number): number {
  first = first + second;
  return first;
}

export function f(): boolean {
  // statements/function/S13.2.1_A6_T1.js
  const x = 1;
  const y = 2;
  const a = 10;
  const b = 20;
  change(x, a);
  change(y, b);
  let ok = x === 1 && y === 2 && a === 10 && b === 20;
  // types/reference/S8.7_A6.js
  const n = 1;
  const m = n;
  addFirst2Second(n, m);
  ok = ok && m === 1;
  return ok;
}
