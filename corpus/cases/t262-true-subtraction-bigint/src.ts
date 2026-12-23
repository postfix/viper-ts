// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2017 Robin Templeton. All rights reserved.
//   expressions/subtraction/bigint-arithmetic.js
export function f(): boolean {
  let ok = true;
  // subtraction/bigint-arithmetic.js
  ok = ok && 0xFEDCBA9876543210n - 0xFEDCBA9876543210n === 0x0n;
  ok = ok && 0xFEDCBA9876543210n - -0xFEDCBA97n === 0xFEDCBA997530ECA7n;
  ok = ok && 0xFEDCBA987654320Fn - -0x1n === 0xFEDCBA9876543210n;
  ok = ok && 0xFEDCBA98n - 0x3n === 0xFEDCBA95n;
  ok = ok && 0xFEDCBA97n - 0xFEDCBA987654320Fn === -0xFEDCBA9777777778n;
  ok = ok && 0xFEDCBA97n - -0xFEDCBA98n === 0x1FDB9752Fn;
  ok = ok && 0x1234n - -0x2n === 0x1236n;
  ok = ok && 0x3n - 0x2n === 0x1n;
  ok = ok && 0x2n - 0xFEDCBA98n === -0xFEDCBA96n;
  ok = ok && 0x2n - -0xFEDCBA987654320Fn === 0xFEDCBA9876543211n;
  ok = ok && 0x1n - -0x3n === 0x4n;
  ok = ok && 0x0n - 0x1n === -0x1n;
  ok = ok && -0x1n - 0xFEDCBA97n === -0xFEDCBA98n;
  ok = ok && -0x1n - -0xFEDCBA9876543210n === 0xFEDCBA987654320Fn;
  ok = ok && -0x2n - -0x1234n === 0x1232n;
  ok = ok && -0x3n - 0x0n === -0x3n;
  ok = ok && -0x1234n - 0x1234n === -0x2468n;
  ok = ok && -0xFEDCBA97n - 0xFEDCBA9876543210n === -0xFEDCBA997530ECA7n;
  ok = ok && -0xFEDCBA97n - -0xFEDCBA97n === 0x0n;
  ok = ok && -0xFEDCBA98n - -0x1n === -0xFEDCBA97n;
  ok = ok && -0xFEDCBA987654320Fn - 0x3n === -0xFEDCBA9876543212n;
  ok = ok && -0xFEDCBA9876543210n - 0xFEDCBA987654320Fn === -0x1FDB97530ECA8641Fn;
  ok = ok && -0xFEDCBA9876543210n - -0xFEDCBA98n === -0xFEDCBA9777777778n;
  return ok;
}
