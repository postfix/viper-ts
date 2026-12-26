// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright (c) 2012 Ecma International.  All rights reserved.
//   compound-assignment/11.13.2-17-s.js
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   compound-assignment/S11.13.2_A3.1_T6.js
//   compound-assignment/lshift-whitespace.js
export function f(): boolean {
  let ok = true;
  // compound-assignment/11.13.2-17-s.js
  let v0: number = 1;
  v0 <<= 2;
  ok = ok && v0 === 4;
  // compound-assignment/S11.13.2_A3.1_T6.js
  let v1: number = 1;
  v1 <<= 1;
  ok = ok && v1 === 2;
  // compound-assignment/lshift-whitespace.js
  // U+0009
  let v2: number = 1;
  v2	<<=	1;
  ok = ok && v2 === 2;
  // U+000B
  let v3: number = 1;
  v3<<=1;
  ok = ok && v3 === 2;
  // U+000C
  let v4: number = 1;
  v4<<=1;
  ok = ok && v4 === 2;
  // U+0020
  let v5: number = 1;
  v5 <<= 1;
  ok = ok && v5 === 2;
  // U+00A0
  let v6: number = 1;
  v6 <<= 1;
  ok = ok && v6 === 2;
  // U+000A
  let v7: number = 1;
  v7
<<=
1;
  ok = ok && v7 === 2;
  // U+000D
  let v8: number = 1;
  v8<<=1;
  ok = ok && v8 === 2;
  // U+2028
  let v9: number = 1;
  v9 <<= 1;
  ok = ok && v9 === 2;
  // U+2029
  let v10: number = 1;
  v10 <<= 1;
  ok = ok && v10 === 2;
  // U+0009U+000BU+000CU+0020U+00A0U+000AU+000DU+2028U+2029
  let v11: number = 1;
  v11	  
  <<=	  
  1;
  ok = ok && v11 === 2;
  return ok;
}
