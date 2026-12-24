// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/object/S11.1.5_A1.4.js
//   expressions/object/S11.1.5_A2.js
// Copyright (c) 2012 Ecma International. All rights reserved.
//   expressions/object/11.1.5_5-4-1.js
export function f(): boolean {
  let ok = true;
  // object/S11.1.5_A1.4.js, CHECK#5
  const object = { prop: true };
  ok = ok && object.prop === true;
  // object/S11.1.5_A2.js, CHECK#1
  const x = true;
  const first = { prop: x };
  ok = ok && first.prop === x;
  // CHECK#3, with another name for the field, because one name has one type in a function
  const y = 1;
  const third = { count: y };
  ok = ok && third.count === y;
  // object/11.1.5_5-4-1.js
  const o = { foo: 1 };
  ok = ok && o.foo === 1;
  return ok;
}
