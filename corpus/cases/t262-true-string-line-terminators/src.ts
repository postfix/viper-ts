// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2018 Richard Gibson. All rights reserved.
//   literals/string/line-continuation-double.js
//   literals/string/line-continuation-single.js
//   literals/string/line-separator.js
//   literals/string/paragraph-separator.js
// Copyright (C) 2016 André Bargull. All rights reserved.
//   literals/string/mongolian-vowel-separator.js

// literals/string/line-continuation-double.js
export function continuationDouble(): boolean {
  let ok = true;
  ok = ok && "\
" === "";
  ok = ok && "\" === "";
  ok = ok && "\ " === "";
  ok = ok && "\ " === "";
  ok = ok && "\
" === "";
  return ok;
}

// literals/string/line-continuation-single.js
export function continuationSingle(): boolean {
  let ok = true;
  ok = ok && '\
' === '';
  ok = ok && '\' === '';
  ok = ok && '\ ' === '';
  ok = ok && '\ ' === '';
  ok = ok && '\
' === '';
  return ok;
}

// literals/string/line-separator.js
export function lineSeparator(): boolean {
  let ok = true;
  ok = ok && " " === "\u2028";
  return ok;
}

// literals/string/paragraph-separator.js
export function paragraphSeparator(): boolean {
  let ok = true;
  ok = ok && " " === "\u2029";
  return ok;
}

// literals/string/mongolian-vowel-separator.js
export function vowelSeparator(): boolean {
  let ok = true;
  ok = ok && "᠎" === "\u180E";
  return ok;
}
