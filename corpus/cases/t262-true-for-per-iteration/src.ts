// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2011 the V8 project authors. All rights reserved.
//   statements/for/head-let-fresh-binding-per-iteration.js
//   statements/for/head-const-fresh-binding-per-iteration.js
export function f(): boolean {
  // statements/for/head-let-fresh-binding-per-iteration.js
  let z = 1;
  let s = 0;
  for (let x = 1; z < 2; z = z + 1) {
    s = s + x + z;
  }
  // statements/for/head-const-fresh-binding-per-iteration.js
  let w = 1;
  let t = 0;
  for (const x = 1; w < 2; w = w + 1) {
    t = t + x + w;
  }
  return s === 2 && t === 2;
}
