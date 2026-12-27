// Adapted from Test262 3bdf15a6e251c469fea90cc613486b84272785a7, test/built-ins/Number/isSafeInteger/nan.js.
// Copyright (c) 2016 The V8 Project authors. All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  return Number.isSafeInteger(NaN) === false;
}
