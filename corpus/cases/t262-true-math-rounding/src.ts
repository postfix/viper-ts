// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/built-ins/Math/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   ceil/S15.8.2.6_A1.js
//   ceil/S15.8.2.6_A2.js
//   ceil/S15.8.2.6_A3.js
//   ceil/S15.8.2.6_A4.js
//   ceil/S15.8.2.6_A5.js
//   ceil/S15.8.2.6_A6.js
//   floor/S15.8.2.9_A1.js
//   floor/S15.8.2.9_A2.js
//   floor/S15.8.2.9_A3.js
//   floor/S15.8.2.9_A4.js
//   floor/S15.8.2.9_A5.js
//   floor/S15.8.2.9_A6.js
//   round/S15.8.2.15_A1.js
//   round/S15.8.2.15_A2.js
//   round/S15.8.2.15_A3.js
//   round/S15.8.2.15_A4.js
//   round/S15.8.2.15_A5.js
//   round/S15.8.2.15_A7.js
// Copyright (c) 2014 Ryan Lewis. All rights reserved.
//   trunc/Math.trunc_Infinity.js
//   trunc/Math.trunc_NaN.js
//   trunc/Math.trunc_NegDecimal.js
//   trunc/Math.trunc_PosDecimal.js
//   trunc/Math.trunc_Success.js
//   trunc/Math.trunc_Zero.js
// Copyright 2015 Microsoft Corporation. All rights reserved.
//   trunc/trunc-sampleTests.js
//   trunc/trunc-specialVals.js
export function f(): boolean {
  let ok = true;
  // ceil/S15.8.2.6_A1.js
  ok = ok && Math.ceil(0 / 0) !== Math.ceil(0 / 0);
  // ceil/S15.8.2.6_A2.js
  ok = ok && 1 / Math.ceil(0) === 1 / 0;
  // ceil/S15.8.2.6_A3.js
  ok = ok && 1 / Math.ceil(-0) === 1 / -0;
  // ceil/S15.8.2.6_A4.js
  ok = ok && Math.ceil(1 / 0) === 1 / 0;
  // ceil/S15.8.2.6_A5.js
  ok = ok && Math.ceil(-1 / 0) === -1 / 0;
  // ceil/S15.8.2.6_A6.js
  ok = ok && 1 / Math.ceil(-0.000000000000001) === 1 / -0;
  ok = ok && 1 / Math.ceil(-0.999999999999999) === 1 / -0;
  ok = ok && 1 / Math.ceil(-0.5) === 1 / -0;
  // floor/S15.8.2.9_A1.js
  ok = ok && Math.floor(0 / 0) !== Math.floor(0 / 0);
  // floor/S15.8.2.9_A2.js
  ok = ok && 1 / Math.floor(0) === 1 / 0;
  // floor/S15.8.2.9_A3.js
  ok = ok && 1 / Math.floor(-0) === 1 / -0;
  // floor/S15.8.2.9_A4.js
  ok = ok && Math.floor(1 / 0) === 1 / 0;
  // floor/S15.8.2.9_A5.js
  ok = ok && Math.floor(-1 / 0) === -1 / 0;
  // floor/S15.8.2.9_A6.js
  ok = ok && 1 / Math.floor(0.000000000000001) === 1 / 0;
  ok = ok && 1 / Math.floor(0.999999999999999) === 1 / 0;
  ok = ok && 1 / Math.floor(0.5) === 1 / 0;
  // round/S15.8.2.15_A1.js
  ok = ok && Math.round(0 / 0) !== Math.round(0 / 0);
  // round/S15.8.2.15_A2.js
  ok = ok && 1 / Math.round(0) === 1 / 0;
  // round/S15.8.2.15_A3.js
  ok = ok && 1 / Math.round(-0) === 1 / -0;
  // round/S15.8.2.15_A4.js
  ok = ok && Math.round(1 / 0) === 1 / 0;
  // round/S15.8.2.15_A5.js
  ok = ok && Math.round(-1 / 0) === -1 / 0;
  // round/S15.8.2.15_A7.js
  ok = ok && 1 / Math.round(-0.5) === 1 / -0;
  ok = ok && 1 / Math.round(-0.25) === 1 / -0;
  ok = ok && 1 / Math.round(-0) === 1 / -0;
  ok = ok && 1 / Math.round(0.5 - 2.220446049250313e-16 / 4) === 1 / 0;
  ok = ok && Math.round(-(2 / 2.220446049250313e-16 - 1)) === -(2 / 2.220446049250313e-16 - 1);
  ok = ok && Math.round(-(1.5 / 2.220446049250313e-16 - 1)) === -(1.5 / 2.220446049250313e-16 - 1);
  ok = ok && Math.round(-(1 / 2.220446049250313e-16 + 1)) === -(1 / 2.220446049250313e-16 + 1);
  ok = ok && Math.round(1 / 2.220446049250313e-16 + 1) === 1 / 2.220446049250313e-16 + 1;
  ok = ok && Math.round(1.5 / 2.220446049250313e-16 - 1) === 1.5 / 2.220446049250313e-16 - 1;
  ok = ok && Math.round(2 / 2.220446049250313e-16 - 1) === 2 / 2.220446049250313e-16 - 1;
  // trunc/Math.trunc_Infinity.js
  ok = ok && Math.trunc(1 / 0) === 1 / 0;
  ok = ok && Math.trunc(-1 / 0) === -1 / 0;
  // trunc/Math.trunc_NaN.js
  ok = ok && Math.trunc(0 / 0) !== Math.trunc(0 / 0);
  // trunc/Math.trunc_NegDecimal.js
  ok = ok && 1 / Math.trunc(-0.9) === 1 / -0;
  // trunc/Math.trunc_PosDecimal.js
  ok = ok && 1 / Math.trunc(0.9) === 1 / 0;
  // trunc/Math.trunc_Success.js
  ok = ok && Math.trunc(4578.584949) === 4578;
  // trunc/Math.trunc_Zero.js
  ok = ok && 1 / Math.trunc(0) === 1 / 0;
  // trunc/trunc-sampleTests.js
  ok = ok && 1 / Math.trunc(0.02047410048544407) === 1 / 0;
  ok = ok && 1 / Math.trunc(0.00000000000000001) === 1 / 0;
  ok = ok && 1 / Math.trunc(0.9999999999999999) === 1 / 0;
  ok = ok && 1 / Math.trunc(2.220446049250313e-16) === 1 / 0;
  ok = ok && 1 / Math.trunc(5e-324) === 1 / 0;
  ok = ok && 1 / Math.trunc(-0.02047410048544407) === 1 / -0;
  ok = ok && 1 / Math.trunc(-0.00000000000000001) === 1 / -0;
  ok = ok && 1 / Math.trunc(-0.9999999999999999) === 1 / -0;
  ok = ok && 1 / Math.trunc(-2.220446049250313e-16) === 1 / -0;
  ok = ok && 1 / Math.trunc(-5e-324) === 1 / -0;
  ok = ok && Math.trunc(1.7976931348623157e308) === Math.floor(1.7976931348623157e308);
  ok = ok && Math.trunc(10) === Math.floor(10);
  ok = ok && Math.trunc(3.9) === Math.floor(3.9);
  ok = ok && Math.trunc(4.9) === Math.floor(4.9);
  ok = ok && Math.trunc(-1.7976931348623157e308) === Math.ceil(-1.7976931348623157e308);
  ok = ok && Math.trunc(-10) === Math.ceil(-10);
  ok = ok && Math.trunc(-3.9) === Math.ceil(-3.9);
  ok = ok && Math.trunc(-4.9) === Math.ceil(-4.9);
  // trunc/trunc-specialVals.js
  ok = ok && Math.trunc(-1 / 0) === -1 / 0;
  ok = ok && Math.trunc(1 / 0) === 1 / 0;
  ok = ok && 1 / Math.trunc(-0) === 1 / -0;
  ok = ok && 1 / Math.trunc(0) === 1 / 0;
  return ok;
}
