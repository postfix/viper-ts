// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/compound-assignment/add-whitespace.js expressions/compound-assignment/sub-whitespace.js
//   expressions/compound-assignment/mult-whitespace.js expressions/compound-assignment/div-whitespace.js
export function f(): boolean {
  let ok = true;
  let x = 0;
  // compound-assignment/add-whitespace.js
  x = -1;
  // U+0009
  x	+=	-1;
  ok = ok && x === -2;
  x = -1;
  // U+000B
  x+=-1;
  ok = ok && x === -2;
  x = -1;
  // U+000C
  x+=-1;
  ok = ok && x === -2;
  x = -1;
  // U+0020
  x += -1;
  ok = ok && x === -2;
  x = -1;
  // U+00A0
  x += -1;
  ok = ok && x === -2;
  x = -1;
  // U+000A
  x
+=
-1;
  ok = ok && x === -2;
  x = -1;
  // U+000D
  x+=-1;
  ok = ok && x === -2;
  x = -1;
  // U+2028
  x += -1;
  ok = ok && x === -2;
  x = -1;
  // U+2029
  x += -1;
  ok = ok && x === -2;
  x = -1;
  // U+0009U+000BU+000CU+0020U+00A0U+000AU+000DU+2028U+2029
  x	  
  +=	  
  -1;
  ok = ok && x === -2;
  // compound-assignment/sub-whitespace.js
  x = -1;
  // U+0009
  x	-=	1;
  ok = ok && x === -2;
  x = -1;
  // U+000B
  x-=1;
  ok = ok && x === -2;
  x = -1;
  // U+000C
  x-=1;
  ok = ok && x === -2;
  x = -1;
  // U+0020
  x -= 1;
  ok = ok && x === -2;
  x = -1;
  // U+00A0
  x -= 1;
  ok = ok && x === -2;
  x = -1;
  // U+000A
  x
-=
1;
  ok = ok && x === -2;
  x = -1;
  // U+000D
  x-=1;
  ok = ok && x === -2;
  x = -1;
  // U+2028
  x -= 1;
  ok = ok && x === -2;
  x = -1;
  // U+2029
  x -= 1;
  ok = ok && x === -2;
  x = -1;
  // U+0009U+000BU+000CU+0020U+00A0U+000AU+000DU+2028U+2029
  x	  
  -=	  
  1;
  ok = ok && x === -2;
  // compound-assignment/mult-whitespace.js
  x = -1;
  // U+0009
  x	*=	-1;
  ok = ok && x === 1;
  x = -1;
  // U+000B
  x*=-1;
  ok = ok && x === 1;
  x = -1;
  // U+000C
  x*=-1;
  ok = ok && x === 1;
  x = -1;
  // U+0020
  x *= -1;
  ok = ok && x === 1;
  x = -1;
  // U+00A0
  x *= -1;
  ok = ok && x === 1;
  x = -1;
  // U+000A
  x
*=
-1;
  ok = ok && x === 1;
  x = -1;
  // U+000D
  x*=-1;
  ok = ok && x === 1;
  x = -1;
  // U+2028
  x *= -1;
  ok = ok && x === 1;
  x = -1;
  // U+2029
  x *= -1;
  ok = ok && x === 1;
  x = -1;
  // U+0009U+000BU+000CU+0020U+00A0U+000AU+000DU+2028U+2029
  x	  
  *=	  
  -1;
  ok = ok && x === 1;
  // compound-assignment/div-whitespace.js
  x = -1;
  // U+0009
  x	/=	-1;
  ok = ok && x === 1;
  x = -1;
  // U+000B
  x/=-1;
  ok = ok && x === 1;
  x = -1;
  // U+000C
  x/=-1;
  ok = ok && x === 1;
  x = -1;
  // U+0020
  x /= -1;
  ok = ok && x === 1;
  x = -1;
  // U+00A0
  x /= -1;
  ok = ok && x === 1;
  x = -1;
  // U+000A
  x
/=
-1;
  ok = ok && x === 1;
  x = -1;
  // U+000D
  x/=-1;
  ok = ok && x === 1;
  x = -1;
  // U+2028
  x /= -1;
  ok = ok && x === 1;
  x = -1;
  // U+2029
  x /= -1;
  ok = ok && x === 1;
  x = -1;
  // U+0009U+000BU+000CU+0020U+00A0U+000AU+000DU+2028U+2029
  x	  
  /=	  
  -1;
  ok = ok && x === 1;
  return ok;
}
