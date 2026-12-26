// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright (C) 2017 Josh Wolfe. All rights reserved.
//   right-shift/bigint.js
export function f(): boolean {
  let ok = true;
  // right-shift/bigint.js
  ok = ok && 0n >> 0n === 0n;
  ok = ok && 0b101n >> -1n === 0b1010n;
  ok = ok && 0b101n >> -2n === 0b10100n;
  ok = ok && 0b101n >> -3n === 0b101000n;
  ok = ok && 0b101n >> 1n === 0b10n;
  ok = ok && 0b101n >> 2n === 1n;
  ok = ok && 0b101n >> 3n === 0n;
  ok = ok && 0n >> -128n === 0n;
  ok = ok && 0n >> 128n === 0n;
  ok = ok && 0x246n >> 0n === 0x246n;
  ok = ok && 0x246n >> -127n === 0x12300000000000000000000000000000000n;
  ok = ok && 0x246n >> -128n === 0x24600000000000000000000000000000000n;
  ok = ok && 0x246n >> -129n === 0x48c00000000000000000000000000000000n;
  ok = ok && 0x246n >> 128n === 0n;
  ok = ok && 0x123456789abcdef0fedcba9876543212345678n >> -64n === 0x123456789abcdef0fedcba98765432123456780000000000000000n;
  ok = ok && 0x123456789abcdef0fedcba9876543212345678n >> -32n === 0x123456789abcdef0fedcba987654321234567800000000n;
  ok = ok && 0x123456789abcdef0fedcba9876543212345678n >> -16n === 0x123456789abcdef0fedcba98765432123456780000n;
  ok = ok && 0x123456789abcdef0fedcba9876543212345678n >> 0n === 0x123456789abcdef0fedcba9876543212345678n;
  ok = ok && 0x123456789abcdef0fedcba9876543212345678n >> 16n === 0x123456789abcdef0fedcba987654321234n;
  ok = ok && 0x123456789abcdef0fedcba9876543212345678n >> 32n === 0x123456789abcdef0fedcba98765432n;
  ok = ok && 0x123456789abcdef0fedcba9876543212345678n >> 64n === 0x123456789abcdef0fedcban;
  ok = ok && 0x123456789abcdef0fedcba9876543212345678n >> 127n === 0x2468acn;
  ok = ok && 0x123456789abcdef0fedcba9876543212345678n >> 128n === 0x123456n;
  ok = ok && 0x123456789abcdef0fedcba9876543212345678n >> 129n === 0x91a2bn;
  ok = ok && -5n >> -1n === -0xan;
  ok = ok && -5n >> -2n === -0x14n;
  ok = ok && -5n >> -3n === -0x28n;
  ok = ok && -5n >> 1n === -3n;
  ok = ok && -5n >> 2n === -2n;
  ok = ok && -5n >> 3n === -1n;
  return ok;
}
