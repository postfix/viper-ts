// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   statements/for/S12.6.3_A14.js
export function f(): boolean {
  // CHECK#2
  let i = 1;
  let j = 0;
  for (i = 1; i < 10; i = i * 2) {
    j = j + 1;
  }
  let ok = i === 16 && j === 4;
  // CHECK#3
  j = 0;
  for (i = 16; i > 1; i = i / 2) {
    j = j + 1;
  }
  ok = ok && i === 1 && j === 4;
  // CHECK#5
  j = 0;
  for (i = 2; i < 10; i = i * i) {
    j = j + 1;
  }
  ok = ok && i === 16 && j === 2;
  return ok;
}
