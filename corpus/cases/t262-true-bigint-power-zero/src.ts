// Adapted from Test262 3bdf15a6e251c469fea90cc613486b84272785a7, test/language/expressions/exponentiation/bigint-zero-base-zero-exponent.js.
// Copyright (C) 2017 Robin Templeton. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): bigint {
  return 0n ** 0n;
}
