// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (c) 2012 Ecma International. All rights reserved.
//   types/number/8.5.1.js
// Copyright 2009 the Sputnik authors. All rights reserved.
//   types/number/S8.5_A2.1.js types/number/S8.5_A2.2.js types/number/S8.5_A8.js
//   types/number/S8.5_A11_T1.js types/number/S8.5_A11_T2.js types/number/S8.5_A12.1.js
//   types/number/S8.5_A12.2.js types/number/S8.5_A14_T1.js types/number/S8.5_A14_T2.js
export function f(): boolean {
  const x = 9007199254740994.0;
  const y = 1.0 - 1 / 65536.0;
  const z = x + y;
  const d = z - x;
  const p = 0;
  const m = -0;
  let ok = true;
  ok = ok && 1.797693134862315708145274237317e+308 < 1 / 0;
  ok = ok && 1.797693134862315808e+308 === 1 / 0;
  ok = ok && d === 0;
  ok = ok && !(d === 2);
  ok = ok && 1 / 0 === 1 / 0;
  ok = ok && !(1.0 / p === 1.0 / m);
  ok = ok && p === 0;
  ok = ok && m === -0;
  ok = ok && 1 / 0 === 1 / 0;
  ok = ok && -(1 / 0) === -1 / 0;
  ok = ok && 1e+308 * 2 === 1 / 0;
  ok = ok && -1e+308 * 3 === -1 / 0;
  return ok;
}
