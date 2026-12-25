// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2017 Josh Wolfe. All rights reserved.
//   expressions/postfix-decrement/bigint.js
export function f(): boolean {
  let x = 1n;
  x--;
  return x === 1n;
}
