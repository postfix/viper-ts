// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   unsigned-right-shift/S11.7.3_A2.1_T1.js
//   unsigned-right-shift/S11.7.3_A3_T1.2.js
//   unsigned-right-shift/S11.7.3_A4_T1.js
//   unsigned-right-shift/S11.7.3_A4_T2.js
//   unsigned-right-shift/S11.7.3_A4_T3.js
//   unsigned-right-shift/S11.7.3_A4_T4.js
//   unsigned-right-shift/S11.7.3_A5.1_T1.js
//   unsigned-right-shift/S11.7.3_A5.2_T1.js
//   unsigned-right-shift/S9.6_A1.js
//   unsigned-right-shift/S9.6_A2.1.js
//   unsigned-right-shift/S9.6_A2.2.js
//   unsigned-right-shift/S9.6_A3.1_T2.js
//   unsigned-right-shift/S9.6_A3.2_T1.js
export function f(): boolean {
  let ok = true;
  // unsigned-right-shift/S11.7.3_A2.1_T1.js
  const v0: number = -4;
  ok = ok && v0 >>> 1 === 2147483646;
  const v1: number = 1;
  ok = ok && -4 >>> v1 === 2147483646;
  // unsigned-right-shift/S11.7.3_A3_T1.2.js
  ok = ok && 1 >>> 1 === 0;
  // unsigned-right-shift/S11.7.3_A4_T1.js
  ok = ok && 1 >>> 0 === 1;
  ok = ok && 2048 >>> 5 === 64;
  // unsigned-right-shift/S11.7.3_A4_T2.js
  ok = ok && 1 >>> 16 === 0;
  ok = ok && 1024 >>> 21 === 0;
  // unsigned-right-shift/S11.7.3_A4_T3.js
  ok = ok && 0 >>> 0 === 0;
  ok = ok && 2047 >>> 5 === 63;
  // unsigned-right-shift/S11.7.3_A4_T4.js
  ok = ok && 0 >>> 16 === 0;
  ok = ok && 2047 >>> 21 === 0;
  // unsigned-right-shift/S11.7.3_A5.1_T1.js
  ok = ok && 2147483648.1 >>> 0 === 2147483648;
  ok = ok && 4294967295.1 >>> 0 === 4294967295;
  // unsigned-right-shift/S11.7.3_A5.2_T1.js
  ok = ok && 4294967295 >>> -32.1 === 4294967295;
  ok = ok && 4294967295 >>> -11.1 === 2047;
  // unsigned-right-shift/S9.6_A1.js
  ok = ok && ((0 / 0) >>> 0) === 0;
  ok = ok && 1 / ((0 / 0) >>> 0) === (1 / 0);
  ok = ok && 1 / (0 >>> 0) === (1 / 0);
  ok = ok && (-0 >>> 0) === 0;
  ok = ok && 1 / (-0 >>> 0) === (1 / 0);
  ok = ok && ((1 / 0) >>> 0) === 0;
  ok = ok && 1 / ((1 / 0) >>> 0) === (1 / 0);
  ok = ok && ((-1 / 0) >>> 0) === 0;
  ok = ok && 1 / ((-1 / 0) >>> 0) === (1 / 0);
  // unsigned-right-shift/S9.6_A2.1.js
  ok = ok && (-1 >>> 0) === 4294967295;
  ok = ok && (4294967294 >>> 0) === 4294967294;
  // unsigned-right-shift/S9.6_A2.2.js
  ok = ok && (-2147483647 >>> 0) === 2147483649;
  ok = ok && (-4294967295 >>> 0) === 1;
  // unsigned-right-shift/S9.6_A3.1_T2.js
  ok = ok && (-1.234 >>> 0) === 4294967295;
  // unsigned-right-shift/S9.6_A3.2_T1.js
  ok = ok && (1.2345 >>> 0) === 1;
  return ok;
}
