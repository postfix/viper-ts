// Adapted from Test262 3bdf15a6e251c469fea90cc613486b84272785a7, test/built-ins/Object/is/same-value-x-y-number.js
// and test/built-ins/Object/is/not-same-value-x-y-number.js.
// Copyright (C) 2015 the V8 project authors. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  return Object.is(NaN, NaN) && Object.is(-0, -0) && Object.is(0, 0)
    && !Object.is(0, -0) && !Object.is(-0, 0) && !Object.is(Infinity, -Infinity);
}
