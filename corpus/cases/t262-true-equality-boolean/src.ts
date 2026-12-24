// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/strict-equals/S11.9.4_A3.js expressions/strict-does-not-equals/S11.9.5_A3.js
export function f(t: boolean, f: boolean): boolean {
  let ok = true;
  ok = ok && t === t;
  ok = ok && f === f;
  ok = ok && !(t === f);
  ok = ok && !(f === t);
  ok = ok && !(t !== t);
  ok = ok && !(f !== f);
  ok = ok && t !== f;
  ok = ok && f !== t;
  return ok;
}
