// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   types/string/S8.4_A10.js
//   types/string/S8.4_A5.js

// types/string/S8.4_A10.js
export function pieces(): boolean {
  let ok = true;
  const __str: string = "\u0041A\u0042B\u0043C";
  ok = ok && !(__str !== 'AABBCC');
  const __str__: string = "\u0041\u0042\u0043"+'ABC';
  ok = ok && !(__str__ !== 'ABCABC');
  const str__: string = "ABC"+'\u0041\u0042\u0043';
  ok = ok && !(str__ !== "ABCABC");
  return ok;
}

// types/string/S8.4_A5.js
export function nul(): boolean {
  let ok = true;
  const long: string = "x\0y";
  const short: string = "x";
  ok = ok && !(long === short);
  return ok;
}
