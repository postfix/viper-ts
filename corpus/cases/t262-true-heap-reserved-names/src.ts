// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2012 Ecma International. All rights reserved.
//   expressions/object/ident-name-prop-name-literal-default.js
//   expressions/object/ident-name-prop-name-literal-if-escaped.js
//   expressions/assignment/member-expr-ident-name-case-escaped.js
export function f(): boolean {
  let ok = true;
  // object/ident-name-prop-name-literal-default.js
  const first = { default: 42 };
  ok = ok && first.default === 42;
  // object/ident-name-prop-name-literal-if-escaped.js
  const second = { i\u0066: 42 };
  ok = ok && second.if === 42;
  // assignment/member-expr-ident-name-case-escaped.js
  const third = { case: 0 };
  third.c\u0061se = 42;
  ok = ok && third.case === 42;
  return ok;
}
