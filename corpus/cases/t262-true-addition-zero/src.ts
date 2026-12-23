// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/addition/S11.6.1_A4_T5.js expressions/addition/S11.6.1_A4_T6.js
//   expressions/addition/S11.6.1_A4_T7.js
export function f(): boolean {
  let ok = true;
  // addition/S11.6.1_A4_T5.js
  ok = ok && -0 + -0 === -0;
  ok = ok && 1 / (-0 + -0) === (-1 / 0);
  ok = ok && 0 + -0 === 0;
  ok = ok && 1 / (0 + -0) === (1 / 0);
  ok = ok && -0 + 0 === 0;
  ok = ok && 1 / (-0 + 0) === (1 / 0);
  ok = ok && 0 + 0 === 0;
  ok = ok && 1 / (0 + 0) === (1 / 0);
  // addition/S11.6.1_A4_T6.js
  ok = ok && 1 + -0 === 1;
  ok = ok && 1 + 0 === 1;
  ok = ok && -0 + 1 === 1;
  ok = ok && 0 + 1 === 1;
  ok = ok && 1.7976931348623157e308 + -0 === 1.7976931348623157e308;
  ok = ok && 1.7976931348623157e308 + 0 === 1.7976931348623157e308;
  ok = ok && -0 + 5e-324 === 5e-324;
  ok = ok && 0 + 5e-324 === 5e-324;
  // addition/S11.6.1_A4_T7.js
  ok = ok && -5e-324 + 5e-324 === 0;
  ok = ok && 1 / (-5e-324 + 5e-324) === (1 / 0);
  ok = ok && -1.7976931348623157e308 + 1.7976931348623157e308 === 0;
  ok = ok && 1 / (-1.7976931348623157e308 + 1.7976931348623157e308) === (1 / 0);
  ok = ok && -1 / 1.7976931348623157e308 + 1 / 1.7976931348623157e308 === 0;
  ok = ok && 1 / (-1 / 1.7976931348623157e308 + 1 / 1.7976931348623157e308) === (1 / 0);
  return ok;
}
