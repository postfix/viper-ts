// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/assignment/S11.13.1_A2.1_T1.js
//   expressions/assignment/S11.13.1_A3.1.js
//   expressions/assignment/line-terminator.js
export function f(): boolean {
  let ok = true;
  // assignment/S11.13.1_A2.1_T1.js, CHECK#3
  let x = 0;
  const y = 1;
  x = y;
  ok = ok && x === 1;
  // assignment/S11.13.1_A3.1.js
  let w = 1;
  ok = ok && w === 1;
  w = 1;
  ok = ok && w === 1;
  // assignment/line-terminator.js
  let t = false;
  t
  =
  true;
  return ok && t === true;
}
