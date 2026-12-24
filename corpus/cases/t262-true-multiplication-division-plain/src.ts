// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2026 Cornelius Emase. All rights reserved.
//   expressions/multiplication/number-zero-sign.js
// Copyright (C) 2019 Leo Balter. All rights reserved.
//   expressions/multiplication/line-terminator.js expressions/division/line-terminator.js
//   expressions/division/no-magic-asi.js
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/multiplication/S11.5.1_A2.1_T1.js expressions/multiplication/S11.5.1_A3_T1.2.js
//   expressions/division/S11.5.2_A2.1_T1.js expressions/division/S11.5.2_A3_T1.2.js
export function f(): boolean {
  const x = 1;
  const y = 1;
  const instance = 60;
  const of = 6;
  const g = 2;
  let ok = true;
  ok = ok && 0 * -5 === 0;
  ok = ok && 1 / (0 * -5) === -1 / 0;
  ok = ok && -5 * 0 === 0;
  ok = ok && 1 / (-5 * 0) === -1 / 0;
  ok = ok && 18 *
    2 *
    9 === 324;
  ok = ok && 1 * 1 === 1;
  ok = ok && x * 1 === 1;
  ok = ok && 1 * y === 1;
  ok = ok && x * y === 1;
  ok = ok && 18 /
    2 /
    9 === 1;
  ok = ok && instance / of / g === 5;
  ok = ok && 1 / 1 === 1;
  ok = ok && x / 1 === 1;
  ok = ok && 1 / y === 1;
  ok = ok && x / y === 1;
  return ok;
}
