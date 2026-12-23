// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2011 the V8 project authors. All rights reserved.
//   statements/const/syntax/const.js
export function f(): boolean {
  // const/syntax/const.js
  let ok = true;
  const z = 4;
  {
    const z = 5;
  }
  ok = ok && z === 4;
  if (true) {
    const z = 1;
    ok = ok && z === 1;
  }
  return ok;
}
