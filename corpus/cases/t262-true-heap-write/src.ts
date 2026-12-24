// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/assignment/S8.12.5_A2.js
// Copyright (c) 2012 Ecma International. All rights reserved.
//   types/reference/8.7.2-6-s.js
export function f(): boolean {
  let ok = true;
  // assignment/S8.12.5_A2.js, CHECK#4
  const map = { two: 2 };
  map.two = 3;
  ok = ok && map.two === 3;
  // types/reference/8.7.2-6-s.js
  const o = { b: 0 };
  o.b = 11;
  ok = ok && o.b === 11;
  return ok;
}
