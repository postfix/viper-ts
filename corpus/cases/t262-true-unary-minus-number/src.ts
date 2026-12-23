// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/unary-minus/S11.4.7_A2.1_T1.js expressions/unary-minus/S11.4.7_A3_T2.js
//   expressions/unary-minus/S11.4.7_A4.1.js expressions/unary-minus/S11.4.7_A4.2.js
export function f(): boolean {
  const x = -1;
  const n = 0 / 0;
  let z = 0;
  z = -z;
  let w = -0;
  w = -w;
  let ok = true;
  ok = ok && -1 === -1;
  ok = ok && -(-1) === 1;
  ok = ok && -x === 1;
  ok = ok && -(-x) === -1;
  ok = ok && -(1) === -1;
  ok = ok && -(0 / 0) !== -(0 / 0);
  ok = ok && -n !== -n;
  ok = ok && z === 0;
  ok = ok && 1 / z === -1 / 0;
  ok = ok && w === 0;
  ok = ok && 1 / w === 1 / 0;
  return ok;
}
