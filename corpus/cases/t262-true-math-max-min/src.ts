// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/built-ins/Math/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   max/S15.8.2.11_A1.js
//   max/S15.8.2.11_A2.js
//   min/S15.8.2.12_A1.js
//   min/S15.8.2.12_A2.js
// Copyright (C) 2016 The V8 Project authors. All rights reserved.
//   max/zeros.js
//   min/zeros.js
export function f(): boolean {
  let ok = true;
  // max/S15.8.2.11_A1.js
  ok = ok && Math.max() === -1 / 0;
  // max/S15.8.2.11_A2.js
  ok = ok && Math.max(0 / 0) !== Math.max(0 / 0);
  ok = ok && Math.max(0 / 0, -1 / 0) !== Math.max(0 / 0, -1 / 0);
  ok = ok && Math.max(0 / 0, -0.000000000000001) !== Math.max(0 / 0, -0.000000000000001);
  ok = ok && Math.max(0 / 0, -0) !== Math.max(0 / 0, -0);
  ok = ok && Math.max(0 / 0, 0) !== Math.max(0 / 0, 0);
  ok = ok && Math.max(0 / 0, 0.000000000000001) !== Math.max(0 / 0, 0.000000000000001);
  ok = ok && Math.max(0 / 0, 1 / 0) !== Math.max(0 / 0, 1 / 0);
  ok = ok && Math.max(0 / 0, 0 / 0) !== Math.max(0 / 0, 0 / 0);
  ok = ok && Math.max(-1 / 0, 0 / 0) !== Math.max(-1 / 0, 0 / 0);
  ok = ok && Math.max(-0.000000000000001, 0 / 0) !== Math.max(-0.000000000000001, 0 / 0);
  ok = ok && Math.max(-0, 0 / 0) !== Math.max(-0, 0 / 0);
  ok = ok && Math.max(0, 0 / 0) !== Math.max(0, 0 / 0);
  ok = ok && Math.max(0.000000000000001, 0 / 0) !== Math.max(0.000000000000001, 0 / 0);
  ok = ok && Math.max(1 / 0, 0 / 0) !== Math.max(1 / 0, 0 / 0);
  ok = ok && Math.max(0 / 0, 0 / 0) !== Math.max(0 / 0, 0 / 0);
  ok = ok && Math.max(0 / 0, -0, 0) !== Math.max(0 / 0, -0, 0);
  ok = ok && Math.max(-0, 0 / 0, 0) !== Math.max(-0, 0 / 0, 0);
  ok = ok && Math.max(-0, 0, 0 / 0) !== Math.max(-0, 0, 0 / 0);
  ok = ok && Math.max(0 / 0, -1 / 0, 1 / 0) !== Math.max(0 / 0, -1 / 0, 1 / 0);
  ok = ok && Math.max(-1 / 0, 0 / 0, 1 / 0) !== Math.max(-1 / 0, 0 / 0, 1 / 0);
  ok = ok && Math.max(-1 / 0, 1 / 0, 0 / 0) !== Math.max(-1 / 0, 1 / 0, 0 / 0);
  // max/zeros.js
  ok = ok && 1 / Math.max(0, 0) === 1 / 0;
  ok = ok && 1 / Math.max(-0, -0) === 1 / -0;
  ok = ok && 1 / Math.max(0, -0) === 1 / 0;
  ok = ok && 1 / Math.max(-0, 0) === 1 / 0;
  ok = ok && 1 / Math.max(0, 0, -0) === 1 / 0;
  // min/S15.8.2.12_A1.js
  ok = ok && Math.min() === 1 / 0;
  // min/S15.8.2.12_A2.js
  ok = ok && Math.min(0 / 0) !== Math.min(0 / 0);
  ok = ok && Math.min(0 / 0, -1 / 0) !== Math.min(0 / 0, -1 / 0);
  ok = ok && Math.min(0 / 0, -0.000000000000001) !== Math.min(0 / 0, -0.000000000000001);
  ok = ok && Math.min(0 / 0, -0) !== Math.min(0 / 0, -0);
  ok = ok && Math.min(0 / 0, 0) !== Math.min(0 / 0, 0);
  ok = ok && Math.min(0 / 0, 0.000000000000001) !== Math.min(0 / 0, 0.000000000000001);
  ok = ok && Math.min(0 / 0, 1 / 0) !== Math.min(0 / 0, 1 / 0);
  ok = ok && Math.min(0 / 0, 0 / 0) !== Math.min(0 / 0, 0 / 0);
  ok = ok && Math.min(-1 / 0, 0 / 0) !== Math.min(-1 / 0, 0 / 0);
  ok = ok && Math.min(-0.000000000000001, 0 / 0) !== Math.min(-0.000000000000001, 0 / 0);
  ok = ok && Math.min(-0, 0 / 0) !== Math.min(-0, 0 / 0);
  ok = ok && Math.min(0, 0 / 0) !== Math.min(0, 0 / 0);
  ok = ok && Math.min(0.000000000000001, 0 / 0) !== Math.min(0.000000000000001, 0 / 0);
  ok = ok && Math.min(1 / 0, 0 / 0) !== Math.min(1 / 0, 0 / 0);
  ok = ok && Math.min(0 / 0, 0 / 0) !== Math.min(0 / 0, 0 / 0);
  ok = ok && Math.min(0 / 0, -0, 0) !== Math.min(0 / 0, -0, 0);
  ok = ok && Math.min(-0, 0 / 0, 0) !== Math.min(-0, 0 / 0, 0);
  ok = ok && Math.min(-0, 0, 0 / 0) !== Math.min(-0, 0, 0 / 0);
  ok = ok && Math.min(0 / 0, -1 / 0, 1 / 0) !== Math.min(0 / 0, -1 / 0, 1 / 0);
  ok = ok && Math.min(-1 / 0, 0 / 0, 1 / 0) !== Math.min(-1 / 0, 0 / 0, 1 / 0);
  ok = ok && Math.min(-1 / 0, 1 / 0, 0 / 0) !== Math.min(-1 / 0, 1 / 0, 0 / 0);
  // min/zeros.js
  ok = ok && 1 / Math.min(0, 0) === 1 / 0;
  ok = ok && 1 / Math.min(-0, -0) === 1 / -0;
  ok = ok && 1 / Math.min(0, -0) === 1 / -0;
  ok = ok && 1 / Math.min(-0, 0) === 1 / -0;
  ok = ok && 1 / Math.min(0, 0, -0) === 1 / -0;
  return ok;
}
