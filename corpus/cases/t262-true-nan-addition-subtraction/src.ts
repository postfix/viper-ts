// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/addition/S11.6.1_A4_T1.js expressions/addition/S11.6.1_A4_T2.js
//   expressions/subtraction/S11.6.2_A4_T1.js expressions/subtraction/S11.6.2_A4_T3.js
export function f(y: number): boolean {
  let ok = true;
  // addition/S11.6.1_A4_T1.js
  ok = ok && ((0 / 0) + 1) !== ((0 / 0) + 1);
  ok = ok && (1 + (0 / 0)) !== (1 + (0 / 0));
  ok = ok && ((0 / 0) + (1 / 0)) !== ((0 / 0) + (1 / 0));
  ok = ok && ((1 / 0) + (0 / 0)) !== ((1 / 0) + (0 / 0));
  ok = ok && ((0 / 0) + (-1 / 0)) !== ((0 / 0) + (-1 / 0));
  ok = ok && ((-1 / 0) + (0 / 0)) !== ((-1 / 0) + (0 / 0));
  // addition/S11.6.1_A4_T2.js
  ok = ok && ((1 / 0) + (-1 / 0)) !== ((1 / 0) + (-1 / 0));
  ok = ok && ((-1 / 0) + (1 / 0)) !== ((-1 / 0) + (1 / 0));
  // subtraction/S11.6.2_A4_T1.js
  ok = ok && ((0 / 0) - 1) !== ((0 / 0) - 1);
  ok = ok && (1 - (0 / 0)) !== (1 - (0 / 0));
  ok = ok && ((0 / 0) - (1 / 0)) !== ((0 / 0) - (1 / 0));
  ok = ok && ((1 / 0) - (0 / 0)) !== ((1 / 0) - (0 / 0));
  ok = ok && ((0 / 0) - (-1 / 0)) !== ((0 / 0) - (-1 / 0));
  ok = ok && ((-1 / 0) - (0 / 0)) !== ((-1 / 0) - (0 / 0));
  // subtraction/S11.6.2_A4_T3.js
  ok = ok && ((1 / 0) - (1 / 0)) !== ((1 / 0) - (1 / 0));
  ok = ok && ((-1 / 0) - (-1 / 0)) !== ((-1 / 0) - (-1 / 0));
  // any other operand
  ok = ok && (0 / 0) + y !== (0 / 0) + y;
  ok = ok && y + (0 / 0) !== y + (0 / 0);
  ok = ok && (0 / 0) - y !== (0 / 0) - y;
  ok = ok && y - (0 / 0) !== y - (0 / 0);
  return ok;
}
