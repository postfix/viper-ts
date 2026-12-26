// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   bitwise-not/S11.4.8_A2.1_T1.js
//   bitwise-not/S11.4.8_A3_T2.js
//   bitwise-not/S9.5_A2.1_T2.js
//   bitwise-not/S9.5_A2.2_T2.js
//   bitwise-not/S9.5_A2.3_T2.js
//   bitwise-not/S9.5_A3.2_T2.js
export function f(): boolean {
  let ok = true;
  // bitwise-not/S11.4.8_A2.1_T1.js
  const v0: number = 0;
  ok = ok && ~v0 === -1;
  const v1: number = 0;
  ok = ok && ~(~v1) === 0;
  ok = ok && ~0 === -1;
  ok = ok && ~(~0) === 0;
  // bitwise-not/S11.4.8_A3_T2.js
  ok = ok && ~0.1 === -1;
  ok = ok && ~(0 / 0) === -1;
  ok = ok && ~1 === -2;
  ok = ok && ~(1 / 0) === -1;
  // bitwise-not/S9.5_A2.1_T2.js
  ok = ok && ~-2147483649 === ~2147483647;
  ok = ok && ~-4294967296 === ~0;
  ok = ok && ~2147483648 === ~-2147483648;
  ok = ok && ~4294967296 === ~0;
  // bitwise-not/S9.5_A2.2_T2.js
  ok = ok && ~-2147483647 === 2147483646;
  ok = ok && (~4294967295 << 0) === ~-1;
  ok = ok && (~4294967297 << 0) === ~1;
  ok = ok && (~-4294967296 << 0) === ~0;
  ok = ok && (~8589934591 << 0) === ~-1;
  ok = ok && (~8589934593 << 0) === ~1;
  ok = ok && ~-2147483648 === ~-2147483648;
  ok = ok && (~4294967296 << 0) === ~0;
  ok = ok && (~-4294967295 << 0) === ~1;
  ok = ok && (~-4294967297 << 0) === ~-1;
  ok = ok && (~8589934592 << 0) === ~0;
  // bitwise-not/S9.5_A2.3_T2.js
  ok = ok && ~2147483647 === -2147483648;
  ok = ok && ~2147483649 === ~-2147483647;
  ok = ok && ~4294967295 === ~-1;
  ok = ok && ~4294967297 === ~1;
  // bitwise-not/S9.5_A3.2_T2.js
  ok = ok && ~1.2345 === ~1;
  ok = ok && ~-5.4321 === ~-5;
  return ok;
}
