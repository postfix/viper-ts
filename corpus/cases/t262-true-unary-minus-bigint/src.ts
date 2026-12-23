// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2017 Josh Wolfe. All rights reserved.
//   expressions/unary-minus/bigint.js
export function f(): boolean {
  const one: bigint = 1n;
  let ok = true;
  ok = ok && -0n === 0n;
  ok = ok && -(0n) === 0n;
  ok = ok && -1n !== one;
  ok = ok && -(1n) === -1n;
  ok = ok && -(1n) !== 1n;
  ok = ok && -(-1n) === 1n;
  ok = ok && -(-1n) !== -1n;
  ok = ok && - - 1n === 1n;
  ok = ok && - - 1n !== -1n;
  ok = ok && -(0x1fffffffffffff01n) === -0x1fffffffffffff01n;
  ok = ok && -(0x1fffffffffffff01n) !== 0x1fffffffffffff01n;
  ok = ok && -(0x1fffffffffffff01n) !== -0x1fffffffffffff00n;
  return ok;
}
