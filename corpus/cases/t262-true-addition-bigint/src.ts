// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2017 Robin Templeton. All rights reserved.
//   expressions/addition/bigint-arithmetic.js
export function f(): boolean {
  let ok = true;
  // addition/bigint-arithmetic.js
  ok = ok && 0xFEDCBA9876543210n + 0xFEDCBA9876543210n === 0x1FDB97530ECA86420n;
  ok = ok && 0xFEDCBA9876543210n + 0x1n === 0xFEDCBA9876543211n;
  ok = ok && 0xFEDCBA9876543210n + -0xFEDCBA98n === 0xFEDCBA9777777778n;
  ok = ok && 0xFEDCBA987654320Fn + 0x3n === 0xFEDCBA9876543212n;
  ok = ok && 0xFEDCBA987654320Fn + -0x1234n === 0xFEDCBA9876541FDBn;
  ok = ok && 0xFEDCBA98n + 0x1234n === 0xFEDCCCCCn;
  ok = ok && 0xFEDCBA98n + -0x3n === 0xFEDCBA95n;
  ok = ok && 0xFEDCBA97n + 0x1234n === 0xFEDCCCCBn;
  ok = ok && 0xFEDCBA97n + -0x3n === 0xFEDCBA94n;
  ok = ok && 0x1234n + 0x3n === 0x1237n;
  ok = ok && 0x1234n + -0x1234n === 0x0n;
  ok = ok && 0x3n + 0x1n === 0x4n;
  ok = ok && 0x3n + -0xFEDCBA98n === -0xFEDCBA95n;
  ok = ok && 0x2n + -0x2n === 0x0n;
  ok = ok && 0x1n + 0x1n === 0x2n;
  ok = ok && 0x1n + -0xFEDCBA98n === -0xFEDCBA97n;
  ok = ok && 0x0n + -0x1234n === -0x1234n;
  ok = ok && -0x1n + -0x3n === -0x4n;
  ok = ok && -0x2n + -0x3n === -0x5n;
  ok = ok && -0x3n + -0x1234n === -0x1237n;
  ok = ok && -0x1234n + -0xFEDCBA98n === -0xFEDCCCCCn;
  ok = ok && -0xFEDCBA98n + -0xFEDCBA98n === -0x1FDB97530n;
  return ok;
}
