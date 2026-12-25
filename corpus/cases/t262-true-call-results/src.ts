// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
// Copyright (C) 2016 the V8 project authors. All rights reserved.
//   statements/function/S13.2.1_A7_T4.js
//   statements/function/S13_A4_T2.js
//   module-code/eval-gtbndng-local-bndng-const.js
//   module-code/eval-gtbndng-local-bndng-let.js
export function truth(): boolean {
  const x = true;
  return x;
}

export function next(arg: number): number {
  arg = arg + 1;
  return arg;
}

export function f(): boolean {
  // statements/function/S13.2.1_A7_T4.js
  const x = truth();
  // module-code/eval-gtbndng-local-bndng-const.js
  const constBinding = 89;
  // module-code/eval-gtbndng-local-bndng-let.js
  let letBinding = 1;
  const before = letBinding === 1;
  letBinding = 2;
  // statements/function/S13_A4_T2.js
  return x && next(1) === 2 && constBinding === 89 && before && letBinding === 2;
}
