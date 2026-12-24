// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/strict-equals/S11.9.4_A4.1_T1.js expressions/strict-equals/S11.9.4_A4.1_T2.js
//   expressions/strict-does-not-equals/S11.9.5_A4.1_T1.js
//   expressions/strict-does-not-equals/S11.9.5_A4.1_T2.js types/number/S8.5_A1.js
//   types/number/S8.5_A5.js
export function f(y: number): boolean {
  const n = 0 / 0;
  let ok = true;
  ok = ok && !(0 / 0 === 1);
  ok = ok && 0 / 0 !== 1;
  ok = ok && !(0 / 0 === 0 / 0);
  ok = ok && 0 / 0 !== 0 / 0;
  ok = ok && !(0 / 0 === 1 / 0);
  ok = ok && 0 / 0 !== 1 / 0;
  ok = ok && !(0 / 0 === -1 / 0);
  ok = ok && 0 / 0 !== -1 / 0;
  ok = ok && !(0 / 0 === 1.7976931348623157e308);
  ok = ok && 0 / 0 !== 1.7976931348623157e308;
  ok = ok && !(0 / 0 === 5e-324);
  ok = ok && 0 / 0 !== 5e-324;
  ok = ok && !(-1 === 0 / 0);
  ok = ok && -1 !== 0 / 0;
  ok = ok && !(1 / 0 === 0 / 0);
  ok = ok && 1 / 0 !== 0 / 0;
  ok = ok && !(-1 / 0 === 0 / 0);
  ok = ok && -1 / 0 !== 0 / 0;
  ok = ok && !(1.7976931348623157e308 === 0 / 0);
  ok = ok && 1.7976931348623157e308 !== 0 / 0;
  ok = ok && !(5e-324 === 0 / 0);
  ok = ok && 5e-324 !== 0 / 0;
  ok = ok && !(y === 0 / 0);
  ok = ok && 0 / 0 !== y;
  ok = ok && !(n === n);
  ok = ok && !(n >= 0.0);
  ok = ok && !(n <= 0.0);
  ok = ok && (!(n <= 0.0 || n >= 0.0));
  return ok;
}
