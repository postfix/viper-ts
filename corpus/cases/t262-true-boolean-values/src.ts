// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   types/boolean/S8.3_A1_T1.js types/boolean/S8.3_A1_T2.js types/boolean/S8.3_A3.js
//   expressions/grouping/S11.1.6_A3_T1.js expressions/grouping/S11.1.6_A3_T2.js
export function f(t: boolean, f: boolean): boolean {
  let ok = true;
  // types/boolean/S8.3_A1_T1.js
  const x = true;
  const y = false;
  ok = ok && x === t;
  ok = ok && y === f;
  // types/boolean/S8.3_A1_T2.js, CHECK#5 and CHECK#7
  ok = ok && !(t === f);
  ok = ok && !(f === t);
  // types/boolean/S8.3_A3.js, CHECK#1 and CHECK#3
  ok = ok && !false === t;
  ok = ok && !true === f;
  // expressions/grouping/S11.1.6_A3_T1.js, CHECK#1
  ok = ok && (true) === t;
  // expressions/grouping/S11.1.6_A3_T2.js, CHECK#1
  ok = ok && (1) === 1;
  return ok;
}
