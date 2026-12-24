// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/conditional/S11.12_A2.1_T1.js expressions/conditional/S11.12_A3_T1.js
//   expressions/conditional/S11.12_A4_T1.js
export function f(t: boolean, f: boolean): boolean {
  let ok = true;
  ok = ok && (t ? f : t) === f;
  ok = ok && (f ? f : t) === t;
  ok = ok && (f ? f : t) === t;
  ok = ok && (t ? f : t) === f;
  return ok;
}
