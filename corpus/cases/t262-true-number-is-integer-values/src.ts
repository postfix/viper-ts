// Adapted from Test262 commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// test/built-ins/Number/isInteger/integers.js
// test/built-ins/Number/isInteger/non-integers.js
// Copyright (c) 2014 Ryan Lewis. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  return (Number.isInteger(478))
    && (!Number.isInteger(6.75))
    && (!Number.isInteger(-0.000001));
}
