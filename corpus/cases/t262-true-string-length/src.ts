// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   types/string/S8.4_A3.js
//   types/string/S8.4_A4.js

// types/string/S8.4_A3.js
export function eight(): boolean {
  let ok = true;
  const __str = "ABCDEFGH";
  ok = ok && !(__str.length !== 8);
  return ok;
}

// types/string/S8.4_A4.js
export function empty(): boolean {
  let ok = true;
  const __str = "";
  ok = ok && !(__str.length !== 0);
  return ok;
}
