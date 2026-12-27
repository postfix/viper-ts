// Adapted from Test262 3bdf15a6e251c469fea90cc613486b84272785a7, test/built-ins/Object/is/not-same-value-x-y-type.js.
// Copyright (C) 2015 the V8 project authors. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  return !Object.is(NaN, undefined) && !Object.is(NaN, null)
    && !Object.is(true, undefined) && !Object.is(true, null)
    && !Object.is(false, undefined) && !Object.is(false, null)
    && !Object.is(0, undefined) && !Object.is(0, null);
}
