// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   bitwise-or/S11.10.3_A2.1_T1.js
//   bitwise-or/S11.10.3_A3_T1.2.js
export function f(): boolean {
  let ok = true;
  // bitwise-or/S11.10.3_A2.1_T1.js
  const v0: number = 1;
  ok = ok && (v0 | 0) === 1;
  const v1: number = 0;
  ok = ok && (1 | v1) === 1;
  const v2: number = 1;
  const v3: number = 0;
  ok = ok && (v2 | v3) === 1;
  ok = ok && (1 | 0) === 1;
  // bitwise-or/S11.10.3_A3_T1.2.js
  ok = ok && (1 | 1) === 1;
  return ok;
}
