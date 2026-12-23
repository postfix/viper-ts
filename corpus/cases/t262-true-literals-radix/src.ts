// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   literals/numeric/S7.8.3_A5.1_T1.js literals/numeric/S7.8.3_A5.1_T2.js
//   literals/numeric/S7.8.3_A5.1_T3.js literals/numeric/S7.8.3_A5.1_T4.js
//   literals/numeric/S7.8.3_A5.1_T5.js literals/numeric/S7.8.3_A5.1_T6.js
//   literals/numeric/S7.8.3_A5.1_T7.js literals/numeric/S7.8.3_A5.1_T8.js
// Copyright (C) 2015 the V8 project authors. All rights reserved.
//   literals/numeric/binary.js literals/numeric/octal.js
export function f(): boolean {
  let ok = true;
  // numeric/S7.8.3_A5.1_T1.js
  ok = ok && 0x0 === 0;
  ok = ok && 0x1 === 1;
  ok = ok && 0x8 === 8;
  ok = ok && 0xE === 14;
  ok = ok && 0xF === 15;
  // numeric/S7.8.3_A5.1_T2.js
  ok = ok && 0X0 === 0;
  ok = ok && 0X1 === 1;
  ok = ok && 0X8 === 8;
  ok = ok && 0XE === 14;
  ok = ok && 0XF === 15;
  // numeric/S7.8.3_A5.1_T3.js
  ok = ok && 0x0 === 0;
  ok = ok && 0x1 === 1;
  ok = ok && 0x1000 === 4096;
  ok = ok && 0x1000000 === 16777216;
  ok = ok && 0x10000000 === 268435456;
  // numeric/S7.8.3_A5.1_T4.js
  ok = ok && 0X0 === 0;
  ok = ok && 0X1 === 1;
  ok = ok && 0X1000 === 4096;
  ok = ok && 0X1000000 === 16777216;
  ok = ok && 0X10000000 === 268435456;
  // numeric/S7.8.3_A5.1_T5.js
  ok = ok && 0x00 === 0;
  ok = ok && 0x01 === 1;
  ok = ok && 0x01000 === 4096;
  ok = ok && 0x01000000 === 16777216;
  ok = ok && 0x010000000 === 268435456;
  // numeric/S7.8.3_A5.1_T6.js
  ok = ok && 0X00 === 0;
  ok = ok && 0X01 === 1;
  ok = ok && 0X01000 === 4096;
  ok = ok && 0X01000000 === 16777216;
  ok = ok && 0X010000000 === 268435456;
  // numeric/S7.8.3_A5.1_T7.js
  ok = ok && 0xa === 10;
  ok = ok && 0xb === 11;
  ok = ok && 0xd === 13;
  ok = ok && 0xe === 14;
  ok = ok && 0xf === 15;
  // numeric/S7.8.3_A5.1_T8.js
  ok = ok && 0Xa === 10;
  ok = ok && 0Xb === 11;
  ok = ok && 0Xd === 13;
  ok = ok && 0Xe === 14;
  ok = ok && 0Xf === 15;
  // numeric/binary.js
  ok = ok && 0b0 === 0;
  ok = ok && 0B0 === 0;
  ok = ok && 0b10 === 2;
  ok = ok && 0b011 === 3;
  ok = ok && 0B011 === 3;
  // numeric/octal.js
  ok = ok && 0o0 === 0;
  ok = ok && 0O0 === 0;
  ok = ok && 0o10 === 8;
  ok = ok && 0o077 === 63;
  ok = ok && 0O077 === 63;
  return ok;
}
