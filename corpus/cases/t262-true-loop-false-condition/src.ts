// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
// Copyright (c) 2012 Ecma International. All rights reserved.
// Copyright (C) 2016 the V8 project authors. All rights reserved.
//   statements/while/S12.6.2_A1.js
//   statements/for/12.6.3_2-3-a-ii-13.js
//   statements/for/head-var-bound-names-in-stmt.js
export function f(): boolean {
  // statements/while/S12.6.2_A1.js
  let inDo = 0;
  while (false) {
    inDo = 1;
  }
  // statements/for/12.6.3_2-3-a-ii-13.js
  let count = 0;
  for (let i = 0; false;) {
    count = count + 1;
  }
  // statements/for/head-var-bound-names-in-stmt.js
  let rounds = 0;
  let first = true;
  for (let x = 0; first; first = false) {
    let x = 1;
    rounds = rounds + x;
  }
  return inDo === 0 && count === 0 && rounds === 1;
}
