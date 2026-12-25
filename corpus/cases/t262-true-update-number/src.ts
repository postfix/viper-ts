// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/postfix-increment/S11.3.1_A2.1_T1.js expressions/postfix-increment/S11.3.1_A3_T2.js
//   expressions/postfix-decrement/S11.3.2_A2.1_T1.js expressions/postfix-decrement/S11.3.2_A3_T2.js
//   expressions/prefix-increment/S11.4.4_A2.1_T1.js expressions/prefix-increment/S11.4.4_A3_T2.js
//   expressions/prefix-decrement/S11.4.5_A2.1_T1.js expressions/prefix-decrement/S11.4.5_A3_T2.js
export function f(): boolean {
  let ok = true;
  // postfix-increment/S11.3.1_A2.1_T1.js, CHECK#1
  let a0 = 1;
  a0++;
  ok = ok && a0 === 1 + 1;
  // postfix-increment/S11.3.1_A3_T2.js, CHECK#1
  let b0 = 0.1;
  b0++;
  ok = ok && b0 === 0.1 + 1;
  // postfix-decrement/S11.3.2_A2.1_T1.js, CHECK#1
  let a1 = 1;
  a1--;
  ok = ok && a1 === 1 - 1;
  // postfix-decrement/S11.3.2_A3_T2.js, CHECK#1
  let b1 = 1.1;
  b1--;
  ok = ok && b1 === 1.1 - 1;
  // prefix-increment/S11.4.4_A2.1_T1.js, CHECK#1
  let a2 = 1;
  ++a2;
  ok = ok && a2 === 1 + 1;
  // prefix-increment/S11.4.4_A3_T2.js, CHECK#1
  let b2 = 0.1;
  ++b2;
  ok = ok && b2 === 0.1 + 1;
  // prefix-decrement/S11.4.5_A2.1_T1.js, CHECK#1
  let a3 = 1;
  --a3;
  ok = ok && a3 === 1 - 1;
  // prefix-decrement/S11.4.5_A3_T2.js, CHECK#1
  let b3 = 0.1;
  --b3;
  ok = ok && b3 === 0.1 - 1;
  return ok;
}
