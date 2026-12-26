// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   left-shift/S11.7.1_A2.1_T1.js
//   left-shift/S11.7.1_A3_T1.2.js
//   left-shift/S11.7.1_A4_T1.js
//   left-shift/S11.7.1_A4_T2.js
//   left-shift/S11.7.1_A4_T3.js
//   left-shift/S11.7.1_A4_T4.js
//   left-shift/S11.7.1_A5.1_T1.js
//   left-shift/S11.7.1_A5.2_T1.js
//   left-shift/S9.5_A1_T1.js
//   left-shift/S9.5_A2.1_T1.js
//   left-shift/S9.5_A2.2_T1.js
//   left-shift/S9.5_A2.3_T1.js
//   left-shift/S9.5_A3.1_T2.js
//   left-shift/S9.5_A3.2_T1.js
export function f(): boolean {
  let ok = true;
  // left-shift/S11.7.1_A2.1_T1.js
  const v0: number = 2;
  ok = ok && v0 << 1 === 4;
  const v1: number = 1;
  ok = ok && 2 << v1 === 4;
  // left-shift/S11.7.1_A3_T1.2.js
  ok = ok && 1 << 1 === 2;
  // left-shift/S11.7.1_A4_T1.js
  ok = ok && -1 << 0 === -1;
  ok = ok && -1024 << 5 === -32768;
  // left-shift/S11.7.1_A4_T2.js
  ok = ok && -1 << 16 === -65536;
  ok = ok && -1024 << 21 === -2147483648;
  // left-shift/S11.7.1_A4_T3.js
  ok = ok && 0 << 0 === 0;
  ok = ok && 2047 << 5 === 65504;
  // left-shift/S11.7.1_A4_T4.js
  ok = ok && 2097151 << 26 === -67108864;
  ok = ok && 0 << 16 === 0;
  ok = ok && 1023 << 21 === 2145386496;
  // left-shift/S11.7.1_A5.1_T1.js
  ok = ok && 2147483648.1 << 0 === -2147483648;
  ok = ok && 4294967295.1 << 0 === -1;
  // left-shift/S11.7.1_A5.2_T1.js
  ok = ok && 1 << -32.1 === 1;
  ok = ok && 1 << -11.1 === 2097152;
  // left-shift/S9.5_A1_T1.js
  ok = ok && ((0 / 0) << 0) === 0;
  ok = ok && 1 / ((0 / 0) << 0) === (1 / 0);
  ok = ok && 1 / (0 << 0) === (1 / 0);
  ok = ok && (-0 << 0) === 0;
  ok = ok && 1 / (-0 << 0) === (1 / 0);
  ok = ok && ((1 / 0) << 0) === 0;
  ok = ok && 1 / ((1 / 0) << 0) === (1 / 0);
  ok = ok && ((-1 / 0) << 0) === 0;
  ok = ok && 1 / ((-1 / 0) << 0) === (1 / 0);
  // left-shift/S9.5_A2.1_T1.js
  ok = ok && (-2147483647 << 0) === -2147483647;
  // left-shift/S9.5_A2.2_T1.js
  ok = ok && (4294967295 << 0) === -1;
  // left-shift/S9.5_A2.3_T1.js
  ok = ok && (2147483649 << 0) === -2147483647;
  // left-shift/S9.5_A3.1_T2.js
  ok = ok && (-1.234 << 0) === -1;
  // left-shift/S9.5_A3.2_T1.js
  ok = ok && (1.2345 << 0) === 1;
  return ok;
}
