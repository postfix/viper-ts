// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/strict-equals/S11.9.4_A7.js
export function f(): boolean {
  // strict-equals/S11.9.4_A7.js, CHECK#1
  const first = { value: 0 };
  const second = { value: 0 };
  return first === second;
}
