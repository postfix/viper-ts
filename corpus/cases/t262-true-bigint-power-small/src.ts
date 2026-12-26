// Adapted from Test262 commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// test/language/expressions/exponentiation/bigint-arithmetic.js
// Copyright (C) 2017 Robin Templeton. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  return (0x123n ** 0x3n === 0x178027Bn)
    && (0x123n ** 0x2n === 0x14AC9n)
    && (0x123n ** 0x1n === 0x123n);
}
