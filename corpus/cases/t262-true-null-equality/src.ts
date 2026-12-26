// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   literals/null/S7.8.1_A1_T1.js

// literals/null/S7.8.1_A1_T1.js
export function nulls(): boolean {
  let ok = true;
  ok = ok && !(null !== null);
  return ok;
}
