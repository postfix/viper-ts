// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/property-accessors/S8.12.3_A3.js
export function f(): boolean {
  // property-accessors/S8.12.3_A3.js, CHECK#1
  const map = { shape: 1 };
  return map.shape === 1;
}
