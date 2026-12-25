// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/postfix-increment/whitespace.js expressions/prefix-increment/whitespace.js
//   expressions/postfix-decrement/whitespace.js expressions/prefix-decrement/whitespace.js
export function f(): boolean {
  let ok = true;
  {
    let x = 0;
    // postfix-increment/whitespace.js
    // U+0009
    x	++;
    ok = ok && x === 1;
    // U+000B
    x++;
    ok = ok && x === 2;
    // U+000C
    x++;
    ok = ok && x === 3;
    // U+0020
    x ++;
    ok = ok && x === 4;
    // U+00A0
    x ++;
    ok = ok && x === 5;
    // U+0009U+000BU+000CU+0020U+00A0
    x	  ++;
    ok = ok && x === 6;
  }
  {
    let x = 0;
    // prefix-increment/whitespace.js
    // U+0009
    ++	x;
    ok = ok && x === 1;
    // U+000B
    ++x;
    ok = ok && x === 2;
    // U+000C
    ++x;
    ok = ok && x === 3;
    // U+0020
    ++ x;
    ok = ok && x === 4;
    // U+00A0
    ++ x;
    ok = ok && x === 5;
    // U+000A
    ++
x;
    ok = ok && x === 6;
    // U+000D
    ++x;
    ok = ok && x === 7;
    // U+2028
    ++ x;
    ok = ok && x === 8;
    // U+2029
    ++ x;
    ok = ok && x === 9;
    // U+0009U+000BU+000CU+0020U+00A0U+000AU+000DU+2028U+2029
    ++	  
  x;
    ok = ok && x === 10;
  }
  {
    let x = 0;
    // postfix-decrement/whitespace.js
    // U+0009
    x	--;
    ok = ok && x === -1;
    // U+000B
    x--;
    ok = ok && x === -2;
    // U+000C
    x--;
    ok = ok && x === -3;
    // U+0020
    x --;
    ok = ok && x === -4;
    // U+00A0
    x --;
    ok = ok && x === -5;
    // U+0009U+000BU+000CU+0020U+00A0
    x	  --;
    ok = ok && x === -6;
  }
  {
    let x = 0;
    // prefix-decrement/whitespace.js
    // U+0009
    --	x;
    ok = ok && x === -1;
    // U+000B
    --x;
    ok = ok && x === -2;
    // U+000C
    --x;
    ok = ok && x === -3;
    // U+0020
    -- x;
    ok = ok && x === -4;
    // U+00A0
    -- x;
    ok = ok && x === -5;
    // U+000A
    --
x;
    ok = ok && x === -6;
    // U+000D
    --x;
    ok = ok && x === -7;
    // U+2028
    -- x;
    ok = ok && x === -8;
    // U+2029
    -- x;
    ok = ok && x === -9;
    // U+0009U+000BU+000CU+0020U+00A0U+000AU+000DU+2028U+2029
    --	  
  x;
    ok = ok && x === -10;
  }
  return ok;
}
