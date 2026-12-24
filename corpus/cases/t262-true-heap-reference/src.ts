// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   types/reference/S8.7_A1.js
//   types/reference/S8.7_A7.js
export function f(): boolean {
  let ok = true;
  // types/reference/S8.7_A1.js
  const obj = { oneProperty: 0 };
  const objRef = obj;
  objRef.oneProperty = -1;
  obj.oneProperty = 1;
  ok = ok && objRef.oneProperty === 1;
  // types/reference/S8.7_A7.js
  const n = { age: 0 };
  const m = n;
  m.age = 50;
  ok = ok && n.age === 50;
  return ok;
}
