// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (c) 2012 Ecma International. All rights reserved.
//   expressions/compound-assignment/11.13.2-12-s.js expressions/compound-assignment/11.13.2-13-s.js
//   expressions/compound-assignment/11.13.2-16-s.js expressions/compound-assignment/11.13.2-19-s.js
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/compound-assignment/S11.13.2_A3.1_T1.js expressions/compound-assignment/S11.13.2_A3.1_T2.js
//   expressions/compound-assignment/S11.13.2_A3.1_T4.js expressions/compound-assignment/S11.13.2_A3.1_T5.js
//   expressions/compound-assignment/S11.13.2_A4.1_T1.2.js
//   expressions/compound-assignment/S11.13.2_A4.2_T1.2.js
//   expressions/compound-assignment/S11.13.2_A4.4_T1.2.js
//   expressions/compound-assignment/S11.13.2_A4.5_T1.2.js
export function f(): boolean {
  let ok = true;
  // compound-assignment/11.13.2-12-s.js
  let _11_13_2_12 = 5;
  _11_13_2_12 *= 2;
  ok = ok && _11_13_2_12 === 10;
  // compound-assignment/11.13.2-13-s.js
  let _11_13_2_13 = 6;
  _11_13_2_13 /= 2;
  ok = ok && _11_13_2_13 === 3;
  // compound-assignment/11.13.2-16-s.js
  let _11_13_2_16 = 5;
  _11_13_2_16 -= 2;
  ok = ok && _11_13_2_16 === 3;
  // compound-assignment/11.13.2-19-s.js
  let _11_13_2_19 = -1;
  _11_13_2_19 += 10;
  ok = ok && _11_13_2_19 === 9;
  // compound-assignment/S11.13.2_A3.1_T1.js
  let xT1 = 1;
  xT1 *= -1;
  ok = ok && xT1 === -1;
  let yT1 = 0;
  yT1 = 1;
  yT1 *= -1;
  ok = ok && yT1 === -1;
  // compound-assignment/S11.13.2_A3.1_T2.js
  let xT2 = 1;
  xT2 /= -1;
  ok = ok && xT2 === -1;
  let yT2 = 0;
  yT2 = 1;
  yT2 /= -1;
  ok = ok && yT2 === -1;
  // compound-assignment/S11.13.2_A3.1_T4.js
  let xT4 = 1;
  xT4 += 1;
  ok = ok && xT4 === 2;
  let yT4 = 0;
  yT4 = 1;
  yT4 += 1;
  ok = ok && yT4 === 2;
  // compound-assignment/S11.13.2_A3.1_T5.js
  let xT5 = -1;
  xT5 -= 1;
  ok = ok && xT5 === -2;
  let yT5 = 0;
  yT5 = -1;
  yT5 -= 1;
  ok = ok && yT5 === -2;
  // compound-assignment/S11.13.2_A4.1_T1.2.js, CHECK#1
  let z4_1 = 0;
  z4_1 = 1;
  z4_1 *= 1;
  ok = ok && z4_1 === 1;
  // compound-assignment/S11.13.2_A4.2_T1.2.js, CHECK#1
  let z4_2 = 0;
  z4_2 = 1;
  z4_2 /= 1;
  ok = ok && z4_2 === 1;
  // compound-assignment/S11.13.2_A4.4_T1.2.js, CHECK#1
  let z4_4 = 0;
  z4_4 = 1;
  z4_4 += 1;
  ok = ok && z4_4 === 2;
  // compound-assignment/S11.13.2_A4.5_T1.2.js, CHECK#1
  let z4_5 = 0;
  z4_5 = 1;
  z4_5 -= 1;
  ok = ok && z4_5 === 0;
  return ok;
}
