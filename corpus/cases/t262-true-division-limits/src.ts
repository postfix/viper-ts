// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/division/S11.5.2_A4_T9.js expressions/division/S11.5.2_A4_T10.js
export function f(): boolean {
  let ok = true;
  // division/S11.5.2_A4_T9.js
  ok = ok && 1.7976931348623157e308 / 0.9 === (1 / 0);
  ok = ok && 1.7976931348623157e308 / -0.9 === (-1 / 0);
  ok = ok && 1.7976931348623157e308 / 1 === 1.7976931348623157e308;
  ok = ok && 1.7976931348623157e308 / -1 === -1.7976931348623157e308;
  ok = ok && !(1.7976931348623157e308 / (1.7976931348623157e308 / 0.9) === (1.7976931348623157e308 / 1.7976931348623157e308) / 0.9);
  // division/S11.5.2_A4_T10.js
  ok = ok && 5e-324 / 2.1 === 0;
  ok = ok && 5e-324 / -2.1 === -0;
  ok = ok && 1 / (5e-324 / -2.1) === (-1 / 0);
  ok = ok && 5e-324 / 2.0 === 0;
  ok = ok && 5e-324 / -2.0 === -0;
  ok = ok && 1 / (5e-324 / -2.0) === (-1 / 0);
  ok = ok && 5e-324 / 1.9 === 5e-324;
  ok = ok && 5e-324 / -1.9 === -5e-324;
  ok = ok && 5e-324 / 1.1 === 5e-324;
  ok = ok && 5e-324 / -1.1 === -5e-324;
  return ok;
}
