// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright (c) 2012 Ecma International.  All rights reserved.
//   compound-assignment/11.13.2-22-s.js
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   compound-assignment/S11.13.2_A3.1_T11.js
//   compound-assignment/S11.13.2_A4.11_T1.2.js
//   compound-assignment/or-whitespace.js
export function f(): boolean {
  let ok = true;
  // compound-assignment/11.13.2-22-s.js
  let v0: number = 5;
  v0 |= 2;
  ok = ok && v0 === 7;
  // compound-assignment/S11.13.2_A3.1_T11.js
  let v1: number = 0;
  v1 |= 1;
  ok = ok && v1 === 1;
  let v2: number = 1;
  v2 |= 0;
  ok = ok && v2 === 1;
  // compound-assignment/S11.13.2_A4.11_T1.2.js
  let v3: number = 1;
  v3 |= 1;
  ok = ok && v3 === 1;
  // compound-assignment/or-whitespace.js
  // U+0009
  let v4: number = 0;
  v4	|=	1;
  ok = ok && v4 === 1;
  // U+000B
  let v5: number = 0;
  v5|=1;
  ok = ok && v5 === 1;
  // U+000C
  let v6: number = 0;
  v6|=1;
  ok = ok && v6 === 1;
  // U+0020
  let v7: number = 0;
  v7 |= 1;
  ok = ok && v7 === 1;
  // U+00A0
  let v8: number = 0;
  v8 |= 1;
  ok = ok && v8 === 1;
  // U+000A
  let v9: number = 0;
  v9
|=
1;
  ok = ok && v9 === 1;
  // U+000D
  let v10: number = 0;
  v10|=1;
  ok = ok && v10 === 1;
  // U+2028
  let v11: number = 0;
  v11 |= 1;
  ok = ok && v11 === 1;
  // U+2029
  let v12: number = 0;
  v12 |= 1;
  ok = ok && v12 === 1;
  // U+0009U+000BU+000CU+0020U+00A0U+000AU+000DU+2028U+2029
  let v13: number = 0;
  v13	  
  |=	  
  1;
  ok = ok && v13 === 1;
  return ok;
}
