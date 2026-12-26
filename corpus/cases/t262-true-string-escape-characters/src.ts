// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   literals/string/S7.8.4_A4.1_T2.js
//   literals/string/S7.8.4_A4.3_T7.js

// literals/string/S7.8.4_A4.1_T2.js
export function quotes(): boolean {
  let ok = true;
  ok = ok && !("\'" !== "'");
  ok = ok && !('\"' !== '"');
  return ok;
}

// literals/string/S7.8.4_A4.3_T7.js
export function letters(): boolean {
  let ok = true;
  const b: string = "b";
  const escaped_b: string = "\b";
  ok = ok && !(b === escaped_b);
  const f: string = "f";
  const escaped_f: string = "\f";
  ok = ok && !(f === escaped_f);
  const n: string = "n";
  const escaped_n: string = "\n";
  ok = ok && !(n === escaped_n);
  const r: string = "r";
  const escaped_r: string = "\r";
  ok = ok && !(r === escaped_r);
  const t: string = "t";
  const escaped_t: string = "\t";
  ok = ok && !(t === escaped_t);
  const v: string = "v";
  const escaped_v: string = "\v";
  ok = ok && !(v === escaped_v);
  return ok;
}
