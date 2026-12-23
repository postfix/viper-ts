// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/addition/S11.6.1_A4_T3.js expressions/addition/S11.6.1_A4_T4.js
//   expressions/addition/S11.6.1_A4_T8.js
export function f(): boolean {
  let ok = true;
  // addition/S11.6.1_A4_T3.js
  ok = ok && (1 / 0) + (1 / 0) === (1 / 0);
  ok = ok && (-1 / 0) + (-1 / 0) === (-1 / 0);
  // addition/S11.6.1_A4_T4.js
  ok = ok && (1 / 0) + 1 === (1 / 0);
  ok = ok && -1 + (1 / 0) === (1 / 0);
  ok = ok && (-1 / 0) + 1 === (-1 / 0);
  ok = ok && -1 + (-1 / 0) === (-1 / 0);
  ok = ok && (1 / 0) + 1.7976931348623157e308 === (1 / 0);
  ok = ok && -1.7976931348623157e308 + (1 / 0) === (1 / 0);
  ok = ok && (-1 / 0) + 1.7976931348623157e308 === (-1 / 0);
  ok = ok && -1.7976931348623157e308 + (-1 / 0) === (-1 / 0);
  // addition/S11.6.1_A4_T8.js
  ok = ok && 1.7976931348623157e308 + 1.7976931348623157e308 === (1 / 0);
  ok = ok && -1.7976931348623157e308 - 1.7976931348623157e308 === (-1 / 0);
  ok = ok && 1e+308 + 1e+308 === (1 / 0);
  ok = ok && -8.99e+307 - 8.99e+307 === (-1 / 0);
  return ok;
}
