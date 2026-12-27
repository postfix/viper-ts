// Adapted from Test262 commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// test/built-ins/Number/isNaN/not-nan.js
// Copyright (c) 2016 The V8 Project authors. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  return (!Number.isNaN(1))
    && (!Number.isNaN(-0))
    && (!Number.isNaN(1.1));
}
