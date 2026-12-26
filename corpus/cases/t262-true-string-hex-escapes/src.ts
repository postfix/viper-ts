// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   literals/string/S7.8.4_A6.1_T2.js
//   literals/string/S7.8.4_A6.1_T3.js
//   literals/string/S7.8.4_A5.1_T2.js
//   literals/string/S7.8.4_A5.1_T3.js
// Copyright (C) 2016 the V8 project authors. All rights reserved.
//   literals/string/legacy-octal-escape-sequence.js

// literals/string/S7.8.4_A6.1_T2.js
export function latinCapital(): boolean {
  let ok = true;
  ok = ok && !("\x41" !== "A");
  ok = ok && !("\x42" !== "B");
  ok = ok && !("\x43" !== "C");
  ok = ok && !("\x44" !== "D");
  ok = ok && !("\x45" !== "E");
  ok = ok && !("\x46" !== "F");
  ok = ok && !("\x47" !== "G");
  ok = ok && !("\x48" !== "H");
  ok = ok && !("\x49" !== "I");
  ok = ok && !("\x4A" !== "J");
  ok = ok && !("\x4B" !== "K");
  ok = ok && !("\x4C" !== "L");
  ok = ok && !("\x4D" !== "M");
  ok = ok && !("\x4E" !== "N");
  ok = ok && !("\x4F" !== "O");
  ok = ok && !("\x50" !== "P");
  ok = ok && !("\x51" !== "Q");
  ok = ok && !("\x52" !== "R");
  ok = ok && !("\x53" !== "S");
  ok = ok && !("\x54" !== "T");
  ok = ok && !("\x55" !== "U");
  ok = ok && !("\x56" !== "V");
  ok = ok && !("\x57" !== "W");
  ok = ok && !("\x58" !== "X");
  ok = ok && !("\x59" !== "Y");
  ok = ok && !("\x5A" !== "Z");
  return ok;
}

// literals/string/S7.8.4_A6.1_T3.js
export function latinSmall(): boolean {
  let ok = true;
  ok = ok && !("\x61" !== "a");
  ok = ok && !("\x62" !== "b");
  ok = ok && !("\x63" !== "c");
  ok = ok && !("\x64" !== "d");
  ok = ok && !("\x65" !== "e");
  ok = ok && !("\x66" !== "f");
  ok = ok && !("\x67" !== "g");
  ok = ok && !("\x68" !== "h");
  ok = ok && !("\x69" !== "i");
  ok = ok && !("\x6A" !== "j");
  ok = ok && !("\x6B" !== "k");
  ok = ok && !("\x6C" !== "l");
  ok = ok && !("\x6D" !== "m");
  ok = ok && !("\x6E" !== "n");
  ok = ok && !("\x6F" !== "o");
  ok = ok && !("\x70" !== "p");
  ok = ok && !("\x71" !== "q");
  ok = ok && !("\x72" !== "r");
  ok = ok && !("\x73" !== "s");
  ok = ok && !("\x74" !== "t");
  ok = ok && !("\x75" !== "u");
  ok = ok && !("\x76" !== "v");
  ok = ok && !("\x77" !== "w");
  ok = ok && !("\x78" !== "x");
  ok = ok && !("\x79" !== "y");
  ok = ok && !("\x7A" !== "z");
  return ok;
}

// literals/string/S7.8.4_A5.1_T2.js
export function nulUnicode(): boolean {
  let ok = true;
  ok = ok && !("\u0000" !== "\0");
  return ok;
}

// literals/string/S7.8.4_A5.1_T3.js
export function nulHex(): boolean {
  let ok = true;
  ok = ok && !("\x00" !== "\0");
  return ok;
}

// literals/string/legacy-octal-escape-sequence.js
export function nulDigit(): boolean {
  let ok = true;
  ok = ok && '\0' === '\x00';
  return ok;
}
