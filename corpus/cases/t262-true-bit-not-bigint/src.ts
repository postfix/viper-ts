// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright (C) 2017 Josh Wolfe. All rights reserved.
//   bitwise-not/bigint.js
export function f(): boolean {
  let ok = true;
  // bitwise-not/bigint.js
  ok = ok && ~0n === -1n;
  ok = ok && ~1n === -2n;
  ok = ok && ~-1n === 0n;
  ok = ok && ~~1n === 1n;
  ok = ok && ~0x5an === -0x5bn;
  ok = ok && ~-0x5an === 0x59n;
  ok = ok && ~0xffn === -0x100n;
  ok = ok && ~-0xffn === 0xfen;
  ok = ok && ~0xffffn === -0x10000n;
  ok = ok && ~-0xffffn === 0xfffen;
  ok = ok && ~0xffffffffn === -0x100000000n;
  ok = ok && ~-0xffffffffn === 0xfffffffen;
  ok = ok && ~0xffffffffffffffffn === -0x10000000000000000n;
  ok = ok && ~-0xffffffffffffffffn === 0xfffffffffffffffen;
  ok = ok && ~0x123456789abcdef0fedcba9876543210n === -0x123456789abcdef0fedcba9876543211n;
  return ok;
}
