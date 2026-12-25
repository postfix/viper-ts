// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2011 the V8 project authors. All rights reserved.
//   statements/const/syntax/const-outer-inner-let-bindings.js
//   statements/let/syntax/let-outer-inner-let-bindings.js
export function f(): boolean {
  let ok = true;
  // statements/const/syntax/const-outer-inner-let-bindings.js
  const x = 10;
  const y = 20;
  let i = 0;
  for (const x = 1; i < 1; i = i + 1) {
    const y = 2;
    ok = ok && x === 1;
    ok = ok && y === 2;
  }
  ok = ok && x === 10;
  ok = ok && y === 20;
  // statements/let/syntax/let-outer-inner-let-bindings.js
  let u = 30;
  let v = 40;
  for (let u = 1, k = 0; k < 1; k = k + 1) {
    let v = 2;
    ok = ok && u === 1;
    ok = ok && v === 2;
  }
  ok = ok && u === 30;
  ok = ok && v === 40;
  return ok;
}
