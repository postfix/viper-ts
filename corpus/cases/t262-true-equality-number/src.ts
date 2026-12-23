// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/strict-equals/S11.9.4_A2.1_T1.js
//   expressions/strict-does-not-equals/S11.9.5_A2.1_T1.js expressions/strict-equals/S11.9.4_A4.2.js
//   expressions/strict-does-not-equals/S11.9.5_A4.2.js expressions/strict-equals/S11.9.4_A4.3.js
//   expressions/strict-does-not-equals/S11.9.5_A4.3.js
export function f(): boolean {
  const x = 1;
  const y = 1;
  const one: number = 1;
  const almost: number = 0.999999999999;
  let ok = true;
  ok = ok && 1 === 1;
  ok = ok && x === 1;
  ok = ok && 1 === y;
  ok = ok && x === y;
  ok = ok && !(1 !== 1);
  ok = ok && !(x !== 1);
  ok = ok && !(1 !== y);
  ok = ok && !(x !== y);
  ok = ok && 0 === -0;
  ok = ok && -0 === 0;
  ok = ok && !(0 !== -0);
  ok = ok && !(-0 !== 0);
  ok = ok && 1 / 0 === 1 / 0;
  ok = ok && -1 / 0 === -1 / 0;
  ok = ok && 13 === 13;
  ok = ok && -13 === -13;
  ok = ok && 1.3 === 1.3;
  ok = ok && -1.3 === -1.3;
  ok = ok && 1 / 0 === -(-1 / 0);
  ok = ok && !(one === almost);
  ok = ok && 1.0 === 1;
  ok = ok && !(1 / 0 !== 1 / 0);
  ok = ok && !(-1 / 0 !== -1 / 0);
  ok = ok && !(13 !== 13);
  ok = ok && !(-13 !== -13);
  ok = ok && !(1.3 !== 1.3);
  ok = ok && !(-1.3 !== -1.3);
  ok = ok && !(1 / 0 !== -(-1 / 0));
  ok = ok && one !== almost;
  ok = ok && !(1.0 !== 1);
  return ok;
}
