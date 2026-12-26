// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright (C) 2017 Josh Wolfe. All rights reserved.
//   bitwise-and/bigint.js
export function f(): boolean {
  let ok = true;
  // bitwise-and/bigint.js
  ok = ok && (0b00n & 0b00n) === 0b00n;
  ok = ok && (0b00n & 0b01n) === 0b00n;
  ok = ok && (0b01n & 0b00n) === 0b00n;
  ok = ok && (0b00n & 0b10n) === 0b00n;
  ok = ok && (0b10n & 0b00n) === 0b00n;
  ok = ok && (0b00n & 0b11n) === 0b00n;
  ok = ok && (0b11n & 0b00n) === 0b00n;
  ok = ok && (0b01n & 0b01n) === 0b01n;
  ok = ok && (0b01n & 0b10n) === 0b00n;
  ok = ok && (0b10n & 0b01n) === 0b00n;
  ok = ok && (0b01n & 0b11n) === 0b01n;
  ok = ok && (0b11n & 0b01n) === 0b01n;
  ok = ok && (0b10n & 0b11n) === 0b10n;
  ok = ok && (0b11n & 0b10n) === 0b10n;
  ok = ok && (0xffffffffn & 0n) === 0n;
  ok = ok && (0n & 0xffffffffn) === 0n;
  ok = ok && (0xffffffffn & 0xffffffffn) === 0xffffffffn;
  ok = ok && (0xffffffffffffffffn & 0n) === 0n;
  ok = ok && (0n & 0xffffffffffffffffn) === 0n;
  ok = ok && (0xffffffffffffffffn & 0xffffffffn) === 0xffffffffn;
  ok = ok && (0xffffffffn & 0xffffffffffffffffn) === 0xffffffffn;
  ok = ok && (0xffffffffffffffffn & 0xffffffffffffffffn) === 0xffffffffffffffffn;
  ok = ok && (0n & -1n) === 0n;
  ok = ok && (-1n & 0n) === 0n;
  ok = ok && (0n & -2n) === 0n;
  ok = ok && (-2n & 0n) === 0n;
  ok = ok && (1n & -2n) === 0n;
  ok = ok && (-2n & 1n) === 0n;
  ok = ok && (0xffffffffn & -1n) === 0xffffffffn;
  ok = ok && (-1n & 0xffffffffn) === 0xffffffffn;
  return ok;
}
