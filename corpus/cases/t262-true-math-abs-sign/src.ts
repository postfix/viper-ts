// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/built-ins/Math/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   abs/S15.8.2.1_A1.js
//   abs/S15.8.2.1_A2.js
//   abs/S15.8.2.1_A3.js
// Copyright (C) 2016 The V8 Project authors. All rights reserved.
//   abs/absolute-value.js
// Copyright 2015 Microsoft Corporation. All rights reserved.
//   sign/sign-specialVals.js
export function f(): boolean {
  let ok = true;
  // abs/S15.8.2.1_A1.js
  ok = ok && Math.abs(0 / 0) !== Math.abs(0 / 0);
  // abs/S15.8.2.1_A2.js
  ok = ok && 1 / Math.abs(-0) === 1 / 0;
  // abs/S15.8.2.1_A3.js
  ok = ok && Math.abs(-1 / 0) === 1 / 0;
  // abs/absolute-value.js
  ok = ok && Math.abs(-42) === 42;
  ok = ok && Math.abs(42) === 42;
  ok = ok && Math.abs(-0.000001) === 0.000001;
  ok = ok && Math.abs(0.000001) === 0.000001;
  ok = ok && Math.abs(-1e-17) === 1e-17;
  ok = ok && Math.abs(1e-17) === 1e-17;
  ok = ok && Math.abs(-9007199254740991) === 9007199254740991;
  ok = ok && Math.abs(9007199254740991) === 9007199254740991;
  // sign/sign-specialVals.js
  ok = ok && Math.sign(0 / 0) !== Math.sign(0 / 0);
  ok = ok && 1 / Math.sign(-0) === 1 / -0;
  ok = ok && 1 / Math.sign(0) === 1 / 0;
  ok = ok && Math.sign(-0.000001) === -1;
  ok = ok && Math.sign(-1) === -1;
  ok = ok && Math.sign(-1 / 0) === -1;
  ok = ok && Math.sign(0.000001) === 1;
  ok = ok && Math.sign(1) === 1;
  ok = ok && Math.sign(1 / 0) === 1;
  return ok;
}
