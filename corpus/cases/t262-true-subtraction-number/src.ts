// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/subtraction/S11.6.2_A4_T2.js expressions/subtraction/S11.6.2_A4_T4.js
//   expressions/subtraction/S11.6.2_A4_T5.js expressions/subtraction/S11.6.2_A4_T6.js
//   expressions/subtraction/S11.6.2_A4_T7.js expressions/subtraction/S11.6.2_A4_T8.js
//   expressions/subtraction/S11.6.2_A2.1_T1.js expressions/subtraction/S11.6.2_A3_T1.2.js
export function f(): boolean {
  const x = 1;
  const y = 1;
  let ok = true;
  // subtraction/S11.6.2_A4_T2.js
  ok = ok && (1 / 0) - (-1 / 0) === (1 / 0);
  ok = ok && (-1 / 0) - (1 / 0) === (-1 / 0);
  // subtraction/S11.6.2_A4_T4.js
  ok = ok && (1 / 0) - 1 === (1 / 0);
  ok = ok && -1 - (1 / 0) === (-1 / 0);
  ok = ok && (-1 / 0) - 1 === (-1 / 0);
  ok = ok && -1 - (-1 / 0) === (1 / 0);
  ok = ok && (1 / 0) - 1.7976931348623157e308 === (1 / 0);
  ok = ok && -1.7976931348623157e308 - (1 / 0) === (-1 / 0);
  ok = ok && (-1 / 0) - 1.7976931348623157e308 === (-1 / 0);
  ok = ok && -1.7976931348623157e308 - (-1 / 0) === (1 / 0);
  // subtraction/S11.6.2_A4_T5.js
  ok = ok && -0 - -0 === 0;
  ok = ok && 1 / (-0 - -0) === (1 / 0);
  ok = ok && 0 - -0 === 0;
  ok = ok && 1 / (0 - -0) === (1 / 0);
  ok = ok && -0 - 0 === -0;
  ok = ok && 1 / (-0 - 0) === (-1 / 0);
  ok = ok && 0 - 0 === 0;
  ok = ok && 1 / (0 - 0) === (1 / 0);
  // subtraction/S11.6.2_A4_T6.js
  ok = ok && 1 - -0 === 1;
  ok = ok && 1 - 0 === 1;
  ok = ok && -0 - 1 === -1;
  ok = ok && 0 - 1 === -1;
  ok = ok && 1.7976931348623157e308 - -0 === 1.7976931348623157e308;
  ok = ok && 1.7976931348623157e308 - 0 === 1.7976931348623157e308;
  ok = ok && -0 - 5e-324 === -5e-324;
  ok = ok && 0 - 5e-324 === -5e-324;
  // subtraction/S11.6.2_A4_T7.js
  ok = ok && 5e-324 - 5e-324 === 0;
  ok = ok && 1 / (5e-324 - 5e-324) === (1 / 0);
  ok = ok && -1.7976931348623157e308 - -1.7976931348623157e308 === 0;
  ok = ok && 1 / (-1.7976931348623157e308 - -1.7976931348623157e308) === (1 / 0);
  ok = ok && 1 / 1.7976931348623157e308 - 1 / 1.7976931348623157e308 === 0;
  ok = ok && 1 / (1 / 1.7976931348623157e308 - 1 / 1.7976931348623157e308) === (1 / 0);
  // subtraction/S11.6.2_A4_T8.js
  ok = ok && 1.7976931348623157e308 - -1.7976931348623157e308 === (1 / 0);
  ok = ok && -1.7976931348623157e308 - 1.7976931348623157e308 === (-1 / 0);
  ok = ok && 1e+308 - -1e+308 === (1 / 0);
  ok = ok && -8.99e+307 - 8.99e+307 === (-1 / 0);
  // subtraction/S11.6.2_A2.1_T1.js and S11.6.2_A3_T1.2.js
  ok = ok && 1 - 1 === 0;
  ok = ok && x - 1 === 0;
  ok = ok && 1 - y === 0;
  ok = ok && x - y === 0;
  return ok;
}
