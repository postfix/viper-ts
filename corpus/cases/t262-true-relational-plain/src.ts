// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/less-than/S11.8.1_A2.1_T1.js expressions/less-than-or-equal/S11.8.3_A2.1_T1.js
//   expressions/greater-than/S11.8.2_A2.1_T1.js expressions/greater-than-or-equal/S11.8.4_A2.1_T1.js
//   expressions/less-than/S11.8.1_A3.1_T1.2.js expressions/less-than-or-equal/S11.8.3_A3.1_T1.2.js
//   expressions/greater-than/S11.8.2_A3.1_T1.2.js
//   expressions/greater-than-or-equal/S11.8.4_A3.1_T1.2.js
export function f(): boolean {
  const x = 1;
  const y = 1;
  const two = 2;
  let ok = true;
  ok = ok && 1 < 2;
  ok = ok && x < 2;
  ok = ok && 1 < two;
  ok = ok && x < two;
  ok = ok && !(1 < 1);
  ok = ok && 1 <= 1;
  ok = ok && x <= 1;
  ok = ok && 1 <= y;
  ok = ok && x <= y;
  ok = ok && two > 1;
  ok = ok && two > 1;
  ok = ok && 2 > y;
  ok = ok && two > y;
  ok = ok && !(1 > 1);
  ok = ok && 1 >= 1;
  ok = ok && x >= 1;
  ok = ok && 1 >= y;
  ok = ok && x >= y;
  return ok;
}
