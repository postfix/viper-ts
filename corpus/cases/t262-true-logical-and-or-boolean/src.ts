// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/logical-and/S11.11.1_A2.1_T1.js expressions/logical-and/S11.11.1_A3_T1.js
//   expressions/logical-and/S11.11.1_A4_T1.js expressions/logical-or/S11.11.2_A2.1_T1.js
//   expressions/logical-or/S11.11.2_A3_T1.js expressions/logical-or/S11.11.2_A4_T1.js
export function f(t: boolean, f: boolean): boolean {
  let ok = true;
  ok = ok && ((t || f) === t);
  ok = ok && ((f || t) === t);
  ok = ok && ((f || f) === f);
  ok = ok && ((t || t) === t);
  return ok;
}

export function g(t: boolean, f: boolean): boolean {
  const x = f;
  const y = t;
  let ok = true;
  ok = ok && (f && t) === f;
  ok = ok && (t && f) === f;
  ok = ok && (x && t) === f;
  ok = ok && (x && y) === f;
  ok = ok && (f && f) === f;
  ok = ok && (t && t) === t;
  ok = ok && (t && f) === f;
  return ok;
}
