// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2017 Josh Wolfe. All rights reserved.
//   expressions/strict-equals/bigint-and-bigint.js
//   expressions/strict-does-not-equals/bigint-and-bigint.js
export function f(): boolean {
  // Named, because TypeScript refuses === between two different literal types.
  const k0: bigint = 0n;
  const k1: bigint = 1n;
  const k2: bigint = -1n;
  const k3: bigint = 0x1fffffffffffff01n;
  const k4: bigint = 0x1fffffffffffff02n;
  const k5: bigint = -0x1fffffffffffff01n;
  const k6: bigint = -0x1fffffffffffff02n;
  const k7: bigint = 0x10000000000000000n;
  const k8: bigint = 0x10000000000000001n;
  const k9: bigint = -0x10000000000000000n;
  const k10: bigint = -0x10000000000000001n;
  const k11: bigint = 0x100000000n;
  let ok = true;
  // strict-equals/bigint-and-bigint.js
  ok = ok && (0n === 0n);
  ok = ok && (1n === 1n);
  ok = ok && (-1n === -1n);
  ok = ok && (0n === -0n);
  ok = ok && (-0n === 0n);
  ok = ok && !(k0 === 1n);
  ok = ok && !(k1 === 0n);
  ok = ok && !(k0 === -1n);
  ok = ok && !(k2 === 0n);
  ok = ok && !(k1 === -1n);
  ok = ok && !(k2 === 1n);
  ok = ok && (0x1fffffffffffff01n === 0x1fffffffffffff01n);
  ok = ok && !(k3 === 0x1fffffffffffff02n);
  ok = ok && !(k4 === 0x1fffffffffffff01n);
  ok = ok && (-0x1fffffffffffff01n === -0x1fffffffffffff01n);
  ok = ok && !(k5 === -0x1fffffffffffff02n);
  ok = ok && !(k6 === -0x1fffffffffffff01n);
  ok = ok && !(k7 === 0n);
  ok = ok && !(k0 === 0x10000000000000000n);
  ok = ok && !(k7 === 1n);
  ok = ok && !(k1 === 0x10000000000000000n);
  ok = ok && !(k7 === -1n);
  ok = ok && !(k2 === 0x10000000000000000n);
  ok = ok && !(k8 === 0n);
  ok = ok && !(k0 === 0x10000000000000001n);
  ok = ok && !(k9 === 0n);
  ok = ok && !(k0 === -0x10000000000000000n);
  ok = ok && !(k9 === 1n);
  ok = ok && !(k1 === -0x10000000000000000n);
  ok = ok && !(k9 === -1n);
  ok = ok && !(k2 === -0x10000000000000000n);
  ok = ok && !(k10 === 0n);
  ok = ok && !(k0 === -0x10000000000000001n);
  ok = ok && !(k7 === 0x100000000n);
  ok = ok && !(k11 === 0x10000000000000000n);
  // strict-does-not-equals/bigint-and-bigint.js
  ok = ok && !(0n !== 0n);
  ok = ok && !(1n !== 1n);
  ok = ok && !(-1n !== -1n);
  ok = ok && !(0n !== -0n);
  ok = ok && !(-0n !== 0n);
  ok = ok && k0 !== 1n;
  ok = ok && k1 !== 0n;
  ok = ok && k0 !== -1n;
  ok = ok && k2 !== 0n;
  ok = ok && k1 !== -1n;
  ok = ok && k2 !== 1n;
  ok = ok && !(0x1fffffffffffff01n !== 0x1fffffffffffff01n);
  ok = ok && k3 !== 0x1fffffffffffff02n;
  ok = ok && k4 !== 0x1fffffffffffff01n;
  ok = ok && !(-0x1fffffffffffff01n !== -0x1fffffffffffff01n);
  ok = ok && k5 !== -0x1fffffffffffff02n;
  ok = ok && k6 !== -0x1fffffffffffff01n;
  ok = ok && k7 !== 0n;
  ok = ok && k0 !== 0x10000000000000000n;
  ok = ok && k7 !== 1n;
  ok = ok && k1 !== 0x10000000000000000n;
  ok = ok && k7 !== -1n;
  ok = ok && k2 !== 0x10000000000000000n;
  ok = ok && k8 !== 0n;
  ok = ok && k0 !== 0x10000000000000001n;
  ok = ok && k9 !== 0n;
  ok = ok && k0 !== -0x10000000000000000n;
  ok = ok && k9 !== 1n;
  ok = ok && k1 !== -0x10000000000000000n;
  ok = ok && k9 !== -1n;
  ok = ok && k2 !== -0x10000000000000000n;
  ok = ok && k10 !== 0n;
  ok = ok && k0 !== -0x10000000000000001n;
  ok = ok && k7 !== 0x100000000n;
  ok = ok && k11 !== 0x10000000000000000n;
  return ok;
}
