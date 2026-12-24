// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/division/S11.5.2_A4_T6.js
export function f(): number {
  return 1 / (1 / (-1 / 0));
}
