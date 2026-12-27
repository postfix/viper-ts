// Adapted from Test262 commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// test/built-ins/Object/is/same-value-x-y-boolean.js
// test/built-ins/Object/is/not-same-value-x-y-boolean.js
// Copyright (C) 2015 the V8 project authors. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  return (Object.is(true, true))
    && (Object.is(false, false))
    && (!Object.is(true, false))
    && (!Object.is(false, true));
}
