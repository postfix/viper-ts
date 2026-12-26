// Adapted from Test262 commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// test/built-ins/Number/isSafeInteger/safe-integers.js
// test/built-ins/Number/isSafeInteger/not-safe-integer.js
// test/built-ins/Number/isSafeInteger/not-integer.js
// Copyright (c) 2016 The V8 Project authors. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  return (Number.isSafeInteger(9007199254740991))
    && (!Number.isSafeInteger(9007199254740992))
    && (!Number.isSafeInteger(-9007199254740992))
    && (!Number.isSafeInteger(1.1));
}
