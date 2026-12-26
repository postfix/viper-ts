// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   right-shift/S11.7.2_A2.1_T1.js
//   right-shift/S11.7.2_A3_T1.2.js
//   right-shift/S11.7.2_A4_T1.js
//   right-shift/S11.7.2_A4_T2.js
//   right-shift/S11.7.2_A4_T3.js
//   right-shift/S11.7.2_A4_T4.js
//   right-shift/S11.7.2_A5.1_T1.js
//   right-shift/S11.7.2_A5.2_T1.js
export function f(): boolean {
  let ok = true;
  // right-shift/S11.7.2_A2.1_T1.js
  const v0: number = -4;
  ok = ok && v0 >> 1 === -2;
  const v1: number = 1;
  ok = ok && -4 >> v1 === -2;
  const v2: number = -4;
  const v3: number = 1;
  ok = ok && v2 >> v3 === -2;
  ok = ok && -4 >> 1 === -2;
  // right-shift/S11.7.2_A3_T1.2.js
  ok = ok && 1 >> 1 === 0;
  // right-shift/S11.7.2_A4_T1.js
  ok = ok && -1 >> 0 === -1;
  ok = ok && -1 >> 4 === -1;
  ok = ok && -2147483648 >> 7 === -16777216;
  ok = ok && -1073741824 >> 11 === -524288;
  ok = ok && -536870912 >> 15 === -16384;
  // right-shift/S11.7.2_A4_T2.js
  ok = ok && -1 >> 16 === -1;
  ok = ok && -1 >> 20 === -1;
  ok = ok && -1 >> 24 === -1;
  ok = ok && -1 >> 28 === -1;
  // right-shift/S11.7.2_A4_T3.js
  ok = ok && 0 >> 0 === 0;
  ok = ok && 0 >> 4 === 0;
  ok = ok && 2147483647 >> 7 === 16777215;
  ok = ok && 1073741823 >> 11 === 524287;
  // right-shift/S11.7.2_A4_T4.js
  ok = ok && 0 >> 16 === 0;
  ok = ok && 2147483647 >> 19 === 4095;
  ok = ok && 1073741823 >> 23 === 127;
  ok = ok && 536870911 >> 27 === 3;
  // right-shift/S11.7.2_A5.1_T1.js
  ok = ok && 2147483648.1 >> 0 === -2147483648;
  ok = ok && 6442450944.1 >> 0 === -2147483648;
  ok = ok && 6442450943.1 >> 0 === 2147483647;
  ok = ok && -4294967297.1 >> 0 === -1;
  // right-shift/S11.7.2_A5.2_T1.js
  ok = ok && 2147483647 >> -32.1 === 2147483647;
  ok = ok && 2147483647 >> -16.1 === 32767;
  ok = ok && 2147483647 >> 32.1 === 2147483647;
  ok = ok && 2147483647 >> 48.1 === 32767;
  return ok;
}
