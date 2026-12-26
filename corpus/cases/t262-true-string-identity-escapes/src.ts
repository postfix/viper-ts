// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   literals/string/S7.8.4_A4.2_T2.js
//   literals/string/S7.8.4_A4.2_T4.js
//   literals/string/S7.8.4_A4.2_T6.js
//   literals/string/S7.8.4_A4.2_T8.js

// literals/string/S7.8.4_A4.2_T2.js
export function latinCapital(): boolean {
  let ok = true;
  ok = ok && !("A" !== "\A");
  ok = ok && !("B" !== "\B");
  ok = ok && !("C" !== "\C");
  ok = ok && !("D" !== "\D");
  ok = ok && !("E" !== "\E");
  ok = ok && !("F" !== "\F");
  ok = ok && !("G" !== "\G");
  ok = ok && !("H" !== "\H");
  ok = ok && !("I" !== "\I");
  ok = ok && !("J" !== "\J");
  ok = ok && !("K" !== "\K");
  ok = ok && !("L" !== "\L");
  ok = ok && !("M" !== "\M");
  ok = ok && !("N" !== "\N");
  ok = ok && !("O" !== "\O");
  ok = ok && !("P" !== "\P");
  ok = ok && !("Q" !== "\Q");
  ok = ok && !("R" !== "\R");
  ok = ok && !("S" !== "\S");
  ok = ok && !("T" !== "\T");
  ok = ok && !("U" !== "\U");
  ok = ok && !("V" !== "\V");
  ok = ok && !("W" !== "\W");
  ok = ok && !("X" !== "\X");
  ok = ok && !("Y" !== "\Y");
  ok = ok && !("Z" !== "\Z");
  return ok;
}

// literals/string/S7.8.4_A4.2_T4.js
export function latinSmall(): boolean {
  let ok = true;
  ok = ok && !("a" !== "\a");
  ok = ok && !("c" !== "\c");
  ok = ok && !("d" !== "\d");
  ok = ok && !("e" !== "\e");
  ok = ok && !("g" !== "\g");
  ok = ok && !("h" !== "\h");
  ok = ok && !("i" !== "\i");
  ok = ok && !("j" !== "\j");
  ok = ok && !("k" !== "\k");
  ok = ok && !("l" !== "\l");
  ok = ok && !("m" !== "\m");
  ok = ok && !("o" !== "\o");
  ok = ok && !("p" !== "\p");
  ok = ok && !("q" !== "\q");
  ok = ok && !("s" !== "\s");
  ok = ok && !("w" !== "\w");
  ok = ok && !("y" !== "\y");
  ok = ok && !("z" !== "\z");
  return ok;
}

// literals/string/S7.8.4_A4.2_T6.js
export function cyrillicCapital(): boolean {
  let ok = true;
  ok = ok && !("А" !== "\А");
  ok = ok && !("Б" !== "\Б");
  ok = ok && !("В" !== "\В");
  ok = ok && !("Г" !== "\Г");
  ok = ok && !("Д" !== "\Д");
  ok = ok && !("Е" !== "\Е");
  ok = ok && !("Ж" !== "\Ж");
  ok = ok && !("З" !== "\З");
  ok = ok && !("И" !== "\И");
  ok = ok && !("Й" !== "\Й");
  ok = ok && !("К" !== "\К");
  ok = ok && !("Л" !== "\Л");
  ok = ok && !("М" !== "\М");
  ok = ok && !("Н" !== "\Н");
  ok = ok && !("О" !== "\О");
  ok = ok && !("П" !== "\П");
  ok = ok && !("Р" !== "\Р");
  ok = ok && !("С" !== "\С");
  ok = ok && !("Т" !== "\Т");
  ok = ok && !("У" !== "\У");
  ok = ok && !("Ф" !== "\Ф");
  ok = ok && !("Х" !== "\Х");
  ok = ok && !("Ц" !== "\Ц");
  ok = ok && !("Ч" !== "\Ч");
  ok = ok && !("Ш" !== "\Ш");
  ok = ok && !("Щ" !== "\Щ");
  ok = ok && !("Ъ" !== "\Ъ");
  ok = ok && !("Ы" !== "\Ы");
  ok = ok && !("Ь" !== "\Ь");
  ok = ok && !("Э" !== "\Э");
  ok = ok && !("Ю" !== "\Ю");
  ok = ok && !("Я" !== "\Я");
  ok = ok && !("Ё" !== "\Ё");
  return ok;
}

// literals/string/S7.8.4_A4.2_T8.js
export function cyrillicSmall(): boolean {
  let ok = true;
  ok = ok && !("а" !== "\а");
  ok = ok && !("б" !== "\б");
  ok = ok && !("в" !== "\в");
  ok = ok && !("г" !== "\г");
  ok = ok && !("д" !== "\д");
  ok = ok && !("е" !== "\е");
  ok = ok && !("ж" !== "\ж");
  ok = ok && !("з" !== "\з");
  ok = ok && !("и" !== "\и");
  ok = ok && !("й" !== "\й");
  ok = ok && !("к" !== "\к");
  ok = ok && !("л" !== "\л");
  ok = ok && !("м" !== "\м");
  ok = ok && !("н" !== "\н");
  ok = ok && !("о" !== "\о");
  ok = ok && !("п" !== "\п");
  ok = ok && !("р" !== "\р");
  ok = ok && !("с" !== "\с");
  ok = ok && !("т" !== "\т");
  ok = ok && !("у" !== "\у");
  ok = ok && !("ф" !== "\ф");
  ok = ok && !("х" !== "\х");
  ok = ok && !("ц" !== "\ц");
  ok = ok && !("ч" !== "\ч");
  ok = ok && !("ш" !== "\ш");
  ok = ok && !("щ" !== "\щ");
  ok = ok && !("ъ" !== "\ъ");
  ok = ok && !("ы" !== "\ы");
  ok = ok && !("ь" !== "\ь");
  ok = ok && !("э" !== "\э");
  ok = ok && !("ю" !== "\ю");
  ok = ok && !("я" !== "\я");
  ok = ok && !("ё" !== "\ё");
  return ok;
}
