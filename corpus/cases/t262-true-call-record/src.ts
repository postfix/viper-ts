// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   statements/function/S13.2.1_A4_T1.js
interface Obj {
  foo: number;
}

export function func(arg: Obj): number {
  arg.foo = 7;
  return arg.foo;
}

export function f(): boolean {
  const obj = { foo: 0 };
  func(obj);
  return obj.foo === 7;
}
