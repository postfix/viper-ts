// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   literals/string/S7.8.4_A2.1_T1.js
//   literals/string/S7.8.4_A2.1_T2.js
//   literals/string/S7.8.4_A2.2_T1.js
//   literals/string/S7.8.4_A2.2_T2.js
//   literals/string/S7.8.4_A2.3_T1.js
//   literals/string/S7.8.4_A7.1_T2.js
//   literals/string/S7.8.4_A7.1_T3.js

// literals/string/S7.8.4_A2.1_T1.js
export function latinCapital(): boolean {
  let ok = true;
  ok = ok && !("\u0041" !== "A");
  ok = ok && !("\u0042" !== "B");
  ok = ok && !("\u0043" !== "C");
  ok = ok && !("\u0044" !== "D");
  ok = ok && !("\u0045" !== "E");
  ok = ok && !("\u0046" !== "F");
  ok = ok && !("\u0047" !== "G");
  ok = ok && !("\u0048" !== "H");
  ok = ok && !("\u0049" !== "I");
  ok = ok && !("\u004A" !== "J");
  ok = ok && !("\u004B" !== "K");
  ok = ok && !("\u004C" !== "L");
  ok = ok && !("\u004D" !== "M");
  ok = ok && !("\u004E" !== "N");
  ok = ok && !("\u004F" !== "O");
  ok = ok && !("\u0050" !== "P");
  ok = ok && !("\u0051" !== "Q");
  ok = ok && !("\u0052" !== "R");
  ok = ok && !("\u0053" !== "S");
  ok = ok && !("\u0054" !== "T");
  ok = ok && !("\u0055" !== "U");
  ok = ok && !("\u0056" !== "V");
  ok = ok && !("\u0057" !== "W");
  ok = ok && !("\u0058" !== "X");
  ok = ok && !("\u0059" !== "Y");
  ok = ok && !("\u005A" !== "Z");
  return ok;
}

// literals/string/S7.8.4_A2.1_T2.js
export function latinSmall(): boolean {
  let ok = true;
  ok = ok && !("\u0061" !== "a");
  ok = ok && !("\u0062" !== "b");
  ok = ok && !("\u0063" !== "c");
  ok = ok && !("\u0064" !== "d");
  ok = ok && !("\u0065" !== "e");
  ok = ok && !("\u0066" !== "f");
  ok = ok && !("\u0067" !== "g");
  ok = ok && !("\u0068" !== "h");
  ok = ok && !("\u0069" !== "i");
  ok = ok && !("\u006A" !== "j");
  ok = ok && !("\u006B" !== "k");
  ok = ok && !("\u006C" !== "l");
  ok = ok && !("\u006D" !== "m");
  ok = ok && !("\u006E" !== "n");
  ok = ok && !("\u006F" !== "o");
  ok = ok && !("\u0070" !== "p");
  ok = ok && !("\u0071" !== "q");
  ok = ok && !("\u0072" !== "r");
  ok = ok && !("\u0073" !== "s");
  ok = ok && !("\u0074" !== "t");
  ok = ok && !("\u0075" !== "u");
  ok = ok && !("\u0076" !== "v");
  ok = ok && !("\u0077" !== "w");
  ok = ok && !("\u0078" !== "x");
  ok = ok && !("\u0079" !== "y");
  ok = ok && !("\u007A" !== "z");
  return ok;
}

// literals/string/S7.8.4_A2.2_T1.js
export function cyrillicCapital(): boolean {
  let ok = true;
  ok = ok && !("\u0410" !== "А");
  ok = ok && !("\u0411" !== "Б");
  ok = ok && !("\u0412" !== "В");
  ok = ok && !("\u0413" !== "Г");
  ok = ok && !("\u0414" !== "Д");
  ok = ok && !("\u0415" !== "Е");
  ok = ok && !("\u0416" !== "Ж");
  ok = ok && !("\u0417" !== "З");
  ok = ok && !("\u0418" !== "И");
  ok = ok && !("\u0419" !== "Й");
  ok = ok && !("\u041A" !== "К");
  ok = ok && !("\u041B" !== "Л");
  ok = ok && !("\u041C" !== "М");
  ok = ok && !("\u041D" !== "Н");
  ok = ok && !("\u041E" !== "О");
  ok = ok && !("\u041F" !== "П");
  ok = ok && !("\u0420" !== "Р");
  ok = ok && !("\u0421" !== "С");
  ok = ok && !("\u0422" !== "Т");
  ok = ok && !("\u0423" !== "У");
  ok = ok && !("\u0424" !== "Ф");
  ok = ok && !("\u0425" !== "Х");
  ok = ok && !("\u0426" !== "Ц");
  ok = ok && !("\u0427" !== "Ч");
  ok = ok && !("\u0428" !== "Ш");
  ok = ok && !("\u0429" !== "Щ");
  ok = ok && !("\u042A" !== "Ъ");
  ok = ok && !("\u042B" !== "Ы");
  ok = ok && !("\u042C" !== "Ь");
  ok = ok && !("\u042D" !== "Э");
  ok = ok && !("\u042E" !== "Ю");
  ok = ok && !("\u042F" !== "Я");
  ok = ok && !("\u0401" !== "Ё");
  return ok;
}

// literals/string/S7.8.4_A2.2_T2.js
export function cyrillicSmall(): boolean {
  let ok = true;
  ok = ok && !("\u0430" !== "а");
  ok = ok && !("\u0431" !== "б");
  ok = ok && !("\u0432" !== "в");
  ok = ok && !("\u0433" !== "г");
  ok = ok && !("\u0434" !== "д");
  ok = ok && !("\u0435" !== "е");
  ok = ok && !("\u0436" !== "ж");
  ok = ok && !("\u0437" !== "з");
  ok = ok && !("\u0438" !== "и");
  ok = ok && !("\u0439" !== "й");
  ok = ok && !("\u043A" !== "к");
  ok = ok && !("\u043B" !== "л");
  ok = ok && !("\u043C" !== "м");
  ok = ok && !("\u043D" !== "н");
  ok = ok && !("\u043E" !== "о");
  ok = ok && !("\u043F" !== "п");
  ok = ok && !("\u0440" !== "р");
  ok = ok && !("\u0441" !== "с");
  ok = ok && !("\u0442" !== "т");
  ok = ok && !("\u0443" !== "у");
  ok = ok && !("\u0444" !== "ф");
  ok = ok && !("\u0445" !== "х");
  ok = ok && !("\u0446" !== "ц");
  ok = ok && !("\u0447" !== "ч");
  ok = ok && !("\u0448" !== "ш");
  ok = ok && !("\u0449" !== "щ");
  ok = ok && !("\u044A" !== "ъ");
  ok = ok && !("\u044B" !== "ы");
  ok = ok && !("\u044C" !== "ь");
  ok = ok && !("\u044D" !== "э");
  ok = ok && !("\u044E" !== "ю");
  ok = ok && !("\u044F" !== "я");
  ok = ok && !("\u0451" !== "ё");
  return ok;
}

// literals/string/S7.8.4_A2.3_T1.js
export function digits(): boolean {
  let ok = true;
  ok = ok && !("\u0030" !== "0");
  ok = ok && !("\u0031" !== "1");
  ok = ok && !("\u0032" !== "2");
  ok = ok && !("\u0033" !== "3");
  ok = ok && !("\u0034" !== "4");
  ok = ok && !("\u0035" !== "5");
  ok = ok && !("\u0036" !== "6");
  ok = ok && !("\u0037" !== "7");
  ok = ok && !("\u0038" !== "8");
  ok = ok && !("\u0039" !== "9");
  return ok;
}

// literals/string/S7.8.4_A7.1_T2.js
export function capitalAgain(): boolean {
  let ok = true;
  ok = ok && !("\u0041" !== "A");
  ok = ok && !("\u0042" !== "B");
  ok = ok && !("\u0043" !== "C");
  ok = ok && !("\u0044" !== "D");
  ok = ok && !("\u0045" !== "E");
  ok = ok && !("\u0046" !== "F");
  ok = ok && !("\u0047" !== "G");
  ok = ok && !("\u0048" !== "H");
  ok = ok && !("\u0049" !== "I");
  ok = ok && !("\u004A" !== "J");
  ok = ok && !("\u004B" !== "K");
  ok = ok && !("\u004C" !== "L");
  ok = ok && !("\u004D" !== "M");
  ok = ok && !("\u004E" !== "N");
  ok = ok && !("\u004F" !== "O");
  ok = ok && !("\u0050" !== "P");
  ok = ok && !("\u0051" !== "Q");
  ok = ok && !("\u0052" !== "R");
  ok = ok && !("\u0053" !== "S");
  ok = ok && !("\u0054" !== "T");
  ok = ok && !("\u0055" !== "U");
  ok = ok && !("\u0056" !== "V");
  ok = ok && !("\u0057" !== "W");
  ok = ok && !("\u0058" !== "X");
  ok = ok && !("\u0059" !== "Y");
  ok = ok && !("\u005A" !== "Z");
  return ok;
}

// literals/string/S7.8.4_A7.1_T3.js
export function smallAgain(): boolean {
  let ok = true;
  ok = ok && !("\u0061" !== "a");
  ok = ok && !("\u0062" !== "b");
  ok = ok && !("\u0063" !== "c");
  ok = ok && !("\u0064" !== "d");
  ok = ok && !("\u0065" !== "e");
  ok = ok && !("\u0066" !== "f");
  ok = ok && !("\u0067" !== "g");
  ok = ok && !("\u0068" !== "h");
  ok = ok && !("\u0069" !== "i");
  ok = ok && !("\u006A" !== "j");
  ok = ok && !("\u006B" !== "k");
  ok = ok && !("\u006C" !== "l");
  ok = ok && !("\u006D" !== "m");
  ok = ok && !("\u006E" !== "n");
  ok = ok && !("\u006F" !== "o");
  ok = ok && !("\u0070" !== "p");
  ok = ok && !("\u0071" !== "q");
  ok = ok && !("\u0072" !== "r");
  ok = ok && !("\u0073" !== "s");
  ok = ok && !("\u0074" !== "t");
  ok = ok && !("\u0075" !== "u");
  ok = ok && !("\u0076" !== "v");
  ok = ok && !("\u0077" !== "w");
  ok = ok && !("\u0078" !== "x");
  ok = ok && !("\u0079" !== "y");
  ok = ok && !("\u007A" !== "z");
  return ok;
}
