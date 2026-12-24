// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2017 Robin Templeton. All rights reserved.
//   expressions/division/bigint-complex-infinity.js
// The file expects a RangeError for each dividend with the divisor 0n: the claim that there is none is false.
export function f(a: bigint, b: bigint): bigint {
  return a / b;
}
