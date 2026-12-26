// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/built-ins/Math/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   ceil/S15.8.2.6_A7.js
//   floor/S15.8.2.9_A7.js
// Each file in three loops over the same values, as the prover does not finish with all three facts in one:
// the two numbers are equal, and where one of them is zero, its sign is that of x. So the signs of the two are
// the same, which is what the second assertion of the file says.
// ceil/S15.8.2.6_A7.js
export function ceilValue(): boolean {
  let ok = true;
  let i = -1000;
  while (i < 1000) {
    const x = i / 10;
    ok = ok && Math.ceil(x) === -Math.floor(-x);
    i = i + 1;
  }
  return ok;
}
export function ceilSignLeft(): boolean {
  let ok = true;
  let i = -1000;
  while (i < 1000) {
    const x = i / 10;
    const a = Math.ceil(x);
    ok = ok && (a !== 0 || (1 / a < 0) === (1 / x < 0));
    i = i + 1;
  }
  return ok;
}
export function ceilSignRight(): boolean {
  let ok = true;
  let i = -1000;
  while (i < 1000) {
    const x = i / 10;
    const b = -Math.floor(-x);
    ok = ok && (b !== 0 || (1 / b < 0) === (1 / x < 0));
    i = i + 1;
  }
  return ok;
}
// floor/S15.8.2.9_A7.js
export function floorValue(): boolean {
  let ok = true;
  let i = -1000;
  while (i < 1000) {
    const x = i / 10;
    ok = ok && -Math.ceil(-x) === Math.floor(x);
    i = i + 1;
  }
  return ok;
}
export function floorSignLeft(): boolean {
  let ok = true;
  let i = -1000;
  while (i < 1000) {
    const x = i / 10;
    const a = -Math.ceil(-x);
    ok = ok && (a !== 0 || (1 / a < 0) === (1 / x < 0));
    i = i + 1;
  }
  return ok;
}
export function floorSignRight(): boolean {
  let ok = true;
  let i = -1000;
  while (i < 1000) {
    const x = i / 10;
    const b = Math.floor(x);
    ok = ok && (b !== 0 || (1 / b < 0) === (1 / x < 0));
    i = i + 1;
  }
  return ok;
}
