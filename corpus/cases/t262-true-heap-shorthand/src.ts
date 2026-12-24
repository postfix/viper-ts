// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2015 the V8 project authors. All rights reserved.
//   expressions/object/prop-def-id-valid.js
export function f(): boolean {
  // object/prop-def-id-valid.js
  const attr = 23;
  const obj = { attr };
  return obj.attr === 23;
}
