// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   modulus/S11.5.3_A2.1_T1.js
//   modulus/S11.5.3_A3_T1.2.js
//   modulus/S11.5.3_A4_T1.1.js
//   modulus/S11.5.3_A4_T1.2.js
//   modulus/S11.5.3_A4_T2.js
//   modulus/S11.5.3_A4_T3.js
//   modulus/S11.5.3_A4_T4.js
//   modulus/S11.5.3_A4_T5.js
//   modulus/S11.5.3_A4_T6.js
//   modulus/S11.5.3_A4_T7.js
// Copyright (C) 2019 Leo Balter. All rights reserved.
//   modulus/line-terminator.js
export function f(): boolean {
  let ok = true;
  // modulus/S11.5.3_A2.1_T1.js
  const v0: number = 1;
  ok = ok && v0 % 2 === 1;
  const v1: number = 2;
  ok = ok && 1 % v1 === 1;
  const v2: number = 1;
  const v3: number = 2;
  ok = ok && v2 % v3 === 1;
  ok = ok && 1 % 2 === 1;
  // modulus/S11.5.3_A3_T1.2.js
  ok = ok && 1 % 1 === 0;
  // modulus/S11.5.3_A4_T1.1.js
  ok = ok && ((0 / 0) % (0 / 0)) !== ((0 / 0) % (0 / 0));
  ok = ok && ((0 / 0) % -0) !== ((0 / 0) % -0);
  ok = ok && ((0 / 0) % (-1 / 0)) !== ((0 / 0) % (-1 / 0));
  // modulus/S11.5.3_A4_T1.2.js
  ok = ok && (0 % (0 / 0)) !== (0 % (0 / 0));
  ok = ok && ((1 / 0) % (0 / 0)) !== ((1 / 0) % (0 / 0));
  ok = ok && (1.7976931348623157e308 % (0 / 0)) !== (1.7976931348623157e308 % (0 / 0));
  // modulus/S11.5.3_A4_T2.js
  ok = ok && 1 / (1 % 1) === (1 / 0);
  ok = ok && -1 % 1 === -0;
  ok = ok && 1 / (1 % -1) === (1 / 0);
  ok = ok && 1 / (-1 % -1) === (-1 / 0);
  ok = ok && 1 / (-1 % 1) === (-1 / 0);
  // modulus/S11.5.3_A4_T3.js
  ok = ok && ((-1 / 0) % (1 / 0)) !== ((-1 / 0) % (1 / 0));
  ok = ok && ((-1 / 0) % 1) !== ((-1 / 0) % 1);
  ok = ok && ((-1 / 0) % 1.7976931348623157e308) !== ((-1 / 0) % 1.7976931348623157e308);
  // modulus/S11.5.3_A4_T4.js
  ok = ok && (-0 % 0) !== (-0 % 0);
  ok = ok && (-1 % -0) !== (-1 % -0);
  ok = ok && ((1 / 0) % 0) !== ((1 / 0) % 0);
  // modulus/S11.5.3_A4_T5.js
  ok = ok && 1 % (-1 / 0) === 1;
  ok = ok && 0 % (-1 / 0) === 0;
  ok = ok && 1.7976931348623157e308 % (-1 / 0) === 1.7976931348623157e308;
  ok = ok && 1 / (0 % (1 / 0)) === (1 / 0);
  ok = ok && 1 / (0 % (-1 / 0)) === (1 / 0);
  ok = ok && 1 / (-0 % (1 / 0)) === (-1 / 0);
  ok = ok && 1 / (-0 % (-1 / 0)) === (-1 / 0);
  // modulus/S11.5.3_A4_T6.js
  ok = ok && 0 % 1 === 0;
  ok = ok && 1 / (-0 % 1) === (-1 / 0);
  ok = ok && 0 % 5e-324 === 0;
  ok = ok && 1 / (0 % 1) === (1 / 0);
  ok = ok && 1 / (0 % -1) === (1 / 0);
  ok = ok && 1 / (-0 % -1) === (-1 / 0);
  ok = ok && 1 / (0 % 1.7976931348623157e308) === (1 / 0);
  ok = ok && 1 / (0 % 5e-324) === (1 / 0);
  ok = ok && 1 / (-0 % 1.7976931348623157e308) === (-1 / 0);
  ok = ok && 1 / (-0 % 5e-324) === (-1 / 0);
  // modulus/S11.5.3_A4_T7.js
  const v4: number = 1.3;
  const v5: number = 1.1;
  ok = ok && v4 % v5 === 0.19999999999999996;
  const v6: number = -1.3;
  const v7: number = 1.1;
  ok = ok && v6 % v7 === -0.19999999999999996;
  const v8: number = 1.3;
  const v9: number = -1.1;
  ok = ok && v8 % v9 === 0.19999999999999996;
  // modulus/line-terminator.js
  const v10: number = 18 % 7 % 3;
  ok = ok && v10 === 1;
  return ok;
}
