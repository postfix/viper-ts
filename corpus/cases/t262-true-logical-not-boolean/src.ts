// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/logical-not/S11.4.9_A2.1_T1.js expressions/logical-not/S11.4.9_A3_T1.js
//   expressions/logical-not/S9.2_A3_T2.js
export function f(t: boolean, f: boolean): boolean {
  const x = t;
  let ok = true;
  ok = ok && !t === f;
  ok = ok && !(!t) === t;
  ok = ok && !x === f;
  ok = ok && !(!x) === t;
  ok = ok && !f === t;
  ok = ok && !(t) === f;
  ok = ok && !(f) === t;
  return ok;
}
