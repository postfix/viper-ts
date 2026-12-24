// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/strict-does-not-equals/S11.9.5_A7.js
export function f(): boolean {
  let ok = true;
  // strict-does-not-equals/S11.9.5_A7.js, CHECK#1
  const first = { value: 0 };
  const second = { value: 0 };
  ok = ok && first !== second;
  // CHECK#5
  const x = { value: 0 };
  const y = x;
  ok = ok && !(x !== y);
  return ok;
}
