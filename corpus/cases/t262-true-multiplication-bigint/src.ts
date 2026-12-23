// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2017 Robin Templeton. All rights reserved.
//   expressions/multiplication/bigint-arithmetic.js
export function f(): boolean {
  let ok = true;
  // multiplication/bigint-arithmetic.js
  ok = ok && 0xFEDCBA9876543210n * 0xFEDCBA9876543210n === 0xFDBAC097C8DC5ACCDEEC6CD7A44A4100n;
  ok = ok && 0xFEDCBA9876543210n * -0x1n === -0xFEDCBA9876543210n;
  ok = ok && 0xFEDCBA987654320Fn * 0xFEDCBA98n === 0xFDBAC097530ECA8555409EE8n;
  ok = ok && 0xFEDCBA987654320Fn * -0x3n === -0x2FC962FC962FC962Dn;
  ok = ok && 0xFEDCBA98n * 0x3n === 0x2FC962FC8n;
  ok = ok && 0xFEDCBA98n * -0xFEDCBA98n === -0xFDBAC096DD413A40n;
  ok = ok && 0xFEDCBA97n * -0x1n === -0xFEDCBA97n;
  ok = ok && 0x1234n * 0x3n === 0x369Cn;
  ok = ok && 0x1234n * -0xFEDCBA98n === -0x121F49F496E0n;
  ok = ok && 0x3n * -0x3n === -0x9n;
  ok = ok && 0x2n * -0x1n === -0x2n;
  ok = ok && 0x1n * 0x0n === 0x0n;
  ok = ok && 0x0n * 0x0n === 0x0n;
  ok = ok && -0x1n * -0x1n === 0x1n;
  ok = ok && -0x2n * -0x3n === 0x6n;
  ok = ok && -0x3n * -0xFEDCBA98n === 0x2FC962FC8n;
  ok = ok && -0xFEDCBA97n * -0xFEDCBA98n === 0xFDBAC095DE647FA8n;
  return ok;
}
