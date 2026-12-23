// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/addition/S11.6.1_A4_T9.js expressions/addition/S11.6.1_A2.1_T1.js
//   expressions/addition/S11.6.1_A3.1_T1.2.js
export function f(): boolean {
  const most = 1.7976931348623157e308;
  const x = 1;
  const y = 1;
  let ok = true;
  ok = ok && -most + most + most === (-most + most) + most;
  ok = ok && !((-most + most) + most === -most + (most + most));
  ok = ok && 1 + 1 === 2;
  ok = ok && x + 1 === 2;
  ok = ok && 1 + y === 2;
  ok = ok && x + y === 2;
  ok = ok && 1 + 1 === 2;
  return ok;
}
