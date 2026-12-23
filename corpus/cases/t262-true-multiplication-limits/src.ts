// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/multiplication/S11.5.1_A4_T6.js expressions/multiplication/S11.5.1_A4_T7.js
//   expressions/multiplication/S11.5.1_A4_T8.js
export function f(): boolean {
  let ok = true;
  // multiplication/S11.5.1_A4_T6.js
  ok = ok && 1.7976931348623157e308 * 1.1 === (1 / 0);
  ok = ok && -1.1 * 1.7976931348623157e308 === (-1 / 0);
  ok = ok && 1.7976931348623157e308 * 1 === 1.7976931348623157e308;
  ok = ok && -1 * 1.7976931348623157e308 === -1.7976931348623157e308;
  // multiplication/S11.5.1_A4_T7.js
  ok = ok && 5e-324 * 0.1 === 0;
  ok = ok && -0.1 * 5e-324 === -0;
  ok = ok && 1 / (-0.1 * 5e-324) === (-1 / 0);
  ok = ok && 5e-324 * 0.5 === 0;
  ok = ok && -0.5 * 5e-324 === -0;
  ok = ok && 1 / (-0.5 * 5e-324) === (-1 / 0);
  ok = ok && 5e-324 * 0.51 === 5e-324;
  ok = ok && -0.51 * 5e-324 === -5e-324;
  ok = ok && 5e-324 * 0.9 === 5e-324;
  ok = ok && -0.9 * 5e-324 === -5e-324;
  // multiplication/S11.5.1_A4_T8.js
  ok = ok && 1.7976931348623157e308 * 1.1 * 0.9 === (1.7976931348623157e308 * 1.1) * 0.9;
  ok = ok && !((1.7976931348623157e308 * 1.1) * 0.9 === 1.7976931348623157e308 * (1.1 * 0.9));
  return ok;
}
