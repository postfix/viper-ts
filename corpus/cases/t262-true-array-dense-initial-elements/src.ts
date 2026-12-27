// Adapted from Test262 3bdf15a6e251c469fea90cc613486b84272785a7, test/language/expressions/array/S11.1.4_A1.3.js.
// Copyright 2009 the Sputnik authors.  All rights reserved.
// BSD-3-Clause, see corpus/test262-LICENSE.
export function f(): boolean {
  const array = [1, 2, 3, 4, 5];
  return array[0] === 1 && array[1] === 2 && array[2] === 3 && array[3] === 4;
}
