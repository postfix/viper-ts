// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2017 Robin Templeton. All rights reserved.
//   expressions/division/bigint-arithmetic.js
export function f(): boolean {
  let ok = true;
  // division/bigint-arithmetic.js
  ok = ok && 0xFEDCBA9876543210n / 0xFEDCBA9876543210n === 0x1n;
  ok = ok && 0xFEDCBA9876543210n / -0xFEDCBA98n === -0x100000000n;
  ok = ok && 0xFEDCBA987654320Fn / -0x3n === -0x54F43E32D21C10AFn;
  ok = ok && 0xFEDCBA98n / 0x1n === 0xFEDCBA98n;
  ok = ok && 0xFEDCBA97n / 0x1234n === 0xE0042n;
  ok = ok && 0x1234n / 0xFEDCBA987654320Fn === 0x0n;
  ok = ok && 0x1234n / -0xFEDCBA987654320Fn === 0x0n;
  ok = ok && 0x3n / -0x2n === -0x1n;
  ok = ok && 0x3n / -0x1234n === 0x0n;
  ok = ok && 0x2n / -0x1n === -0x2n;
  ok = ok && 0x1n / 0x3n === 0x0n;
  ok = ok && 0x1n / -0x2n === 0x0n;
  ok = ok && -0x1n / 0xFEDCBA98n === 0x0n;
  ok = ok && -0x1n / 0x2n === 0x0n;
  ok = ok && -0x1n / -0xFEDCBA9876543210n === 0x0n;
  ok = ok && -0x2n / -0xFEDCBA97n === 0x0n;
  ok = ok && -0x3n / 0x2n === -0x1n;
  ok = ok && -0x3n / -0x2n === 0x1n;
  ok = ok && -0x1234n / 0x2n === -0x91An;
  ok = ok && -0xFEDCBA97n / 0xFEDCBA97n === -0x1n;
  ok = ok && -0xFEDCBA98n / 0xFEDCBA9876543210n === 0x0n;
  ok = ok && -0xFEDCBA98n / -0xFEDCBA98n === 0x1n;
  ok = ok && -0xFEDCBA987654320Fn / 0x3n === -0x54F43E32D21C10AFn;
  ok = ok && -0xFEDCBA987654320Fn / -0x3n === 0x54F43E32D21C10AFn;
  ok = ok && -0xFEDCBA9876543210n / 0x1n === -0xFEDCBA9876543210n;
  return ok;
}
