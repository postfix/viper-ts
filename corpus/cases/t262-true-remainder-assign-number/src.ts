// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/expressions/ and their notices:
// Copyright (c) 2012 Ecma International.  All rights reserved.
//   compound-assignment/11.13.2-14-s.js
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   compound-assignment/S11.13.2_A3.1_T3.js
//   compound-assignment/S11.13.2_A4.3_T1.2.js
//   compound-assignment/mod-whitespace.js
export function f(): boolean {
  let ok = true;
  // compound-assignment/11.13.2-14-s.js
  let v0: number = 5;
  v0 %= 2;
  ok = ok && v0 === 1;
  // compound-assignment/S11.13.2_A3.1_T3.js
  let v1: number = -1;
  v1 %= 2;
  ok = ok && v1 === -1;
  // compound-assignment/S11.13.2_A4.3_T1.2.js
  let v2: number = 1;
  v2 %= 1;
  ok = ok && v2 === 0;
  // compound-assignment/mod-whitespace.js
  // U+0009
  let v3: number = -1;
  v3	%=	-1;
  ok = ok && v3 === -0 && 1 / v3 === (-1 / 0);
  // U+000B
  let v4: number = -1;
  v4%=-1;
  ok = ok && v4 === -0 && 1 / v4 === (-1 / 0);
  // U+000C
  let v5: number = -1;
  v5%=-1;
  ok = ok && v5 === -0 && 1 / v5 === (-1 / 0);
  // U+0020
  let v6: number = -1;
  v6 %= -1;
  ok = ok && v6 === -0 && 1 / v6 === (-1 / 0);
  // U+00A0
  let v7: number = -1;
  v7 %= -1;
  ok = ok && v7 === -0 && 1 / v7 === (-1 / 0);
  // U+000A
  let v8: number = -1;
  v8
%=
-1;
  ok = ok && v8 === -0 && 1 / v8 === (-1 / 0);
  // U+000D
  let v9: number = -1;
  v9%=-1;
  ok = ok && v9 === -0 && 1 / v9 === (-1 / 0);
  // U+2028
  let v10: number = -1;
  v10 %= -1;
  ok = ok && v10 === -0 && 1 / v10 === (-1 / 0);
  // U+2029
  let v11: number = -1;
  v11 %= -1;
  ok = ok && v11 === -0 && 1 / v11 === (-1 / 0);
  // U+0009U+000BU+000CU+0020U+00A0U+000AU+000DU+2028U+2029
  let v12: number = -1;
  v12	  
  %=	  
  -1;
  ok = ok && v12 === -0 && 1 / v12 === (-1 / 0);
  return ok;
}
