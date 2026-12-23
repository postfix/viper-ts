// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/division/S11.5.2_A4_T2.js expressions/division/S11.5.2_A4_T3.js
//   expressions/division/S11.5.2_A4_T5.js expressions/division/S11.5.2_A4_T6.js
//   expressions/division/S11.5.2_A4_T8.js
export function f(): boolean {
  let ok = true;
  // division/S11.5.2_A4_T2.js
  ok = ok && 1 / 1 === 1;
  ok = ok && 1 / -1 === -1;
  ok = ok && -1 / 1 === -1;
  ok = ok && -1 / -1 === 1;
  // division/S11.5.2_A4_T3.js
  ok = ok && (-1 / 0) / 0 === (-1 / 0);
  ok = ok && (-1 / 0) / -0 === (1 / 0);
  ok = ok && (1 / 0) / 0 === (1 / 0);
  ok = ok && (1 / 0) / -0 === (-1 / 0);
  // division/S11.5.2_A4_T5.js
  ok = ok && (-1 / 0) / 1 === (-1 / 0);
  ok = ok && (-1 / 0) / -1 === (1 / 0);
  ok = ok && (1 / 0) / 1 === (1 / 0);
  ok = ok && (1 / 0) / -1 === (-1 / 0);
  ok = ok && (1 / 0) / -1.7976931348623157e308 === (-1 / 0);
  ok = ok && (-1 / 0) / 5e-324 === (-1 / 0);
  // division/S11.5.2_A4_T6.js
  ok = ok && 1 / (-1 / 0) === -0;
  ok = ok && 1 / (1 / (-1 / 0)) === (-1 / 0);
  ok = ok && -1 / (-1 / 0) === 0;
  ok = ok && 1 / (-1 / (-1 / 0)) === (1 / 0);
  ok = ok && 1 / (1 / 0) === 0;
  ok = ok && 1 / (1 / (1 / 0)) === (1 / 0);
  ok = ok && -1 / (1 / 0) === -0;
  ok = ok && 1 / (-1 / (1 / 0)) === (-1 / 0);
  // division/S11.5.2_A4_T8.js
  ok = ok && -0 / 1 === -0;
  ok = ok && 1 / (-0 / 1) === (-1 / 0);
  ok = ok && -0 / -1 === 0;
  ok = ok && 1 / (-0 / -1) === (1 / 0);
  ok = ok && 0 / 1 === 0;
  ok = ok && 1 / (0 / 1) === (1 / 0);
  ok = ok && 0 / -1 === -0;
  ok = ok && 1 / (0 / -1) === (-1 / 0);
  ok = ok && 0 / -1.7976931348623157e308 === -0;
  ok = ok && 1 / (0 / -1.7976931348623157e308) === (-1 / 0);
  ok = ok && -0 / 5e-324 === -0;
  ok = ok && 1 / (-0 / 5e-324) === (-1 / 0);
  return ok;
}
