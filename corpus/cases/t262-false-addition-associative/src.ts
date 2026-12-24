// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/addition/S11.6.1_A4_T9.js
export function f(): boolean {
  const most = 1.7976931348623157e308;
  return (-most + most) + most === -most + (most + most);
}
