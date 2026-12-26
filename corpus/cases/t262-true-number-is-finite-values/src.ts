// Adapted from Test262 commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// test/built-ins/Number/isFinite/finite-numbers.js
// test/built-ins/Number/isFinite/infinity.js
// Copyright (C) 2016 The V8 Project authors. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  return (Number.isFinite(10))
    && (Number.isFinite(10.10))
    && (Number.isFinite(9007199254740991))
    && (!Number.isFinite(Infinity))
    && (!Number.isFinite(-Infinity));
}
