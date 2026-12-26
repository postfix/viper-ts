// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/built-ins/Math/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   ceil/S15.8.2.6_A7.js
//   floor/S15.8.2.9_A7.js
// ceil/S15.8.2.6_A7.js
export function ceil(): boolean {
  let ok = true;
  let i = -1000;
  while (i < 1000) {
    const x = i / 10;
    ok = ok && Math.ceil(x) === -Math.floor(-x);
    ok = ok && 1 / Math.ceil(x) === 1 / -Math.floor(-x);
    i = i + 1;
  }
  return ok;
}
// floor/S15.8.2.9_A7.js
export function floor(): boolean {
  let ok = true;
  let i = -1000;
  while (i < 1000) {
    const x = i / 10;
    ok = ok && -Math.ceil(-x) === Math.floor(x);
    ok = ok && 1 / -Math.ceil(-x) === 1 / Math.floor(x);
    i = i + 1;
  }
  return ok;
}
