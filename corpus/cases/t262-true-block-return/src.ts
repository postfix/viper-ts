// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2011 the V8 project authors. All rights reserved.
//   block-scope/return-from/block-let.js block-scope/return-from/block-const.js
export function fromLet(): number {
  let x = 3;
  {
    let y = 6;
    return x + y;
  }
}

export function fromConst(): number {
  const u = 3;
  {
    const v = 6;
    return u + v;
  }
}
