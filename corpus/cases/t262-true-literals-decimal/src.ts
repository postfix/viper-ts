// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   literals/numeric/S7.8.3_A1.1_T1.js literals/numeric/S7.8.3_A1.1_T2.js
//   literals/numeric/S7.8.3_A1.2_T1.js literals/numeric/S7.8.3_A1.2_T2.js
//   literals/numeric/S7.8.3_A1.2_T3.js literals/numeric/S7.8.3_A1.2_T4.js
//   literals/numeric/S7.8.3_A1.2_T5.js literals/numeric/S7.8.3_A1.2_T6.js
//   literals/numeric/S7.8.3_A1.2_T7.js literals/numeric/S7.8.3_A1.2_T8.js
//   literals/numeric/S7.8.3_A2.1_T1.js literals/numeric/S7.8.3_A2.1_T2.js
//   literals/numeric/S7.8.3_A2.1_T3.js literals/numeric/S7.8.3_A2.2_T1.js
//   literals/numeric/S7.8.3_A2.2_T2.js literals/numeric/S7.8.3_A2.2_T3.js
//   literals/numeric/S7.8.3_A2.2_T4.js literals/numeric/S7.8.3_A2.2_T5.js
//   literals/numeric/S7.8.3_A2.2_T6.js literals/numeric/S7.8.3_A2.2_T7.js
//   literals/numeric/S7.8.3_A2.2_T8.js literals/numeric/S7.8.3_A3.1_T1.js
//   literals/numeric/S7.8.3_A3.1_T2.js literals/numeric/S7.8.3_A3.2_T1.js
//   literals/numeric/S7.8.3_A3.2_T2.js literals/numeric/S7.8.3_A3.2_T3.js
//   literals/numeric/S7.8.3_A3.3_T1.js literals/numeric/S7.8.3_A3.3_T2.js
//   literals/numeric/S7.8.3_A3.3_T3.js literals/numeric/S7.8.3_A3.3_T4.js
//   literals/numeric/S7.8.3_A3.3_T5.js literals/numeric/S7.8.3_A3.3_T6.js
//   literals/numeric/S7.8.3_A3.3_T7.js literals/numeric/S7.8.3_A3.3_T8.js
//   literals/numeric/S7.8.3_A3.4_T1.js literals/numeric/S7.8.3_A3.4_T2.js
//   literals/numeric/S7.8.3_A3.4_T3.js literals/numeric/S7.8.3_A3.4_T4.js
//   literals/numeric/S7.8.3_A3.4_T5.js literals/numeric/S7.8.3_A3.4_T6.js
//   literals/numeric/S7.8.3_A3.4_T7.js literals/numeric/S7.8.3_A3.4_T8.js
//   literals/numeric/S7.8.3_A4.2_T1.js literals/numeric/S7.8.3_A4.2_T2.js
//   literals/numeric/S7.8.3_A4.2_T3.js literals/numeric/S7.8.3_A4.2_T4.js
//   literals/numeric/S7.8.3_A4.2_T5.js literals/numeric/S7.8.3_A4.2_T6.js
//   literals/numeric/S7.8.3_A4.2_T7.js literals/numeric/S7.8.3_A4.2_T8.js
export function f(): boolean {
  let ok = true;
  // numeric/S7.8.3_A1.1_T1.js
  ok = ok && 0 === 0;
  ok = ok && 1 === 1;
  ok = ok && 9 === 9;
  // numeric/S7.8.3_A1.1_T2.js
  ok = ok && 11 === 11;
  ok = ok && 22 === 22;
  ok = ok && 99 === 99;
  // numeric/S7.8.3_A1.2_T1.js
  ok = ok && 0e1 === 0;
  ok = ok && 1e1 === 10;
  ok = ok && 9e1 === 90;
  // numeric/S7.8.3_A1.2_T2.js
  ok = ok && 0E1 === 0;
  ok = ok && 1E1 === 10;
  ok = ok && 9E1 === 90;
  // numeric/S7.8.3_A1.2_T3.js
  ok = ok && 0e-1 === 0;
  ok = ok && 1e-1 === 0.1;
  ok = ok && 9e-1 === 0.9;
  // numeric/S7.8.3_A1.2_T4.js
  ok = ok && 0E-1 === 0;
  ok = ok && 1E-1 === 0.1;
  ok = ok && 9E-1 === 0.9;
  // numeric/S7.8.3_A1.2_T5.js
  ok = ok && 0e+1 === 0;
  ok = ok && 1e+1 === 10;
  ok = ok && 9e+1 === 90;
  // numeric/S7.8.3_A1.2_T6.js
  ok = ok && 0E+1 === 0;
  ok = ok && 1E+1 === 10;
  ok = ok && 9E+1 === 90;
  // numeric/S7.8.3_A1.2_T7.js
  ok = ok && 0e0 === 0;
  ok = ok && 1e0 === 1;
  ok = ok && 9e0 === 9;
  // numeric/S7.8.3_A1.2_T8.js
  ok = ok && 0E0 === 0;
  ok = ok && 1E0 === 1;
  ok = ok && 9E0 === 9;
  // numeric/S7.8.3_A2.1_T1.js
  ok = ok && .0 === 0.0;
  ok = ok && .1 === 0.1;
  ok = ok && .9 === 0.9;
  // numeric/S7.8.3_A2.1_T2.js
  ok = ok && .00 === 0.00;
  ok = ok && .11 === 0.11;
  ok = ok && .99 === 0.99;
  // numeric/S7.8.3_A2.1_T3.js
  ok = ok && .00 === 0.0;
  ok = ok && .10 === 0.1;
  ok = ok && .90 === 0.9;
  // numeric/S7.8.3_A2.2_T1.js
  ok = ok && .0e1 === 0;
  ok = ok && .1e1 === 1;
  ok = ok && .9e1 === 9;
  // numeric/S7.8.3_A2.2_T2.js
  ok = ok && .0E1 === 0;
  ok = ok && .1E1 === 1;
  ok = ok && .9E1 === 9;
  // numeric/S7.8.3_A2.2_T3.js
  ok = ok && .0e-1 === 0;
  ok = ok && .1e-1 === 0.01;
  ok = ok && .9e-1 === 0.09;
  // numeric/S7.8.3_A2.2_T4.js
  ok = ok && .0E-1 === 0;
  ok = ok && .1E-1 === 0.01;
  ok = ok && .9E-1 === 0.09;
  // numeric/S7.8.3_A2.2_T5.js
  ok = ok && .0e+1 === 0;
  ok = ok && .1e+1 === 1;
  ok = ok && .9e+1 === 9;
  // numeric/S7.8.3_A2.2_T6.js
  ok = ok && .0E+1 === 0;
  ok = ok && .1E+1 === 1;
  ok = ok && .9E+1 === 9;
  // numeric/S7.8.3_A2.2_T7.js
  ok = ok && .0e0 === 0.0;
  ok = ok && .1e0 === 0.1;
  ok = ok && .9e0 === 0.9;
  // numeric/S7.8.3_A2.2_T8.js
  ok = ok && .0E0 === 0.0;
  ok = ok && .1E0 === 0.1;
  ok = ok && .9E0 === 0.9;
  // numeric/S7.8.3_A3.1_T1.js
  ok = ok && 0. === 0;
  ok = ok && 1. === 1;
  ok = ok && 9. === 9;
  // numeric/S7.8.3_A3.1_T2.js
  ok = ok && 11. === 11;
  ok = ok && 22. === 22;
  ok = ok && 99. === 99;
  // numeric/S7.8.3_A3.2_T1.js
  ok = ok && 0.0 === 0;
  ok = ok && 1.0 === 1;
  ok = ok && 9.0 === 9;
  // numeric/S7.8.3_A3.2_T2.js
  ok = ok && 0.00 === 0;
  ok = ok && 1.00 === 1;
  ok = ok && 9.00 === 9;
  // numeric/S7.8.3_A3.2_T3.js
  ok = ok && 0.0 === 0.0;
  ok = ok && 1.1 === 1.1;
  ok = ok && 9.9 === 9.9;
  // numeric/S7.8.3_A3.3_T1.js
  ok = ok && 0.e1 === 0;
  ok = ok && 1.e1 === 10;
  ok = ok && 9.e1 === 90;
  // numeric/S7.8.3_A3.3_T2.js
  ok = ok && 0.E1 === 0;
  ok = ok && 1.E1 === 10;
  ok = ok && 9.E1 === 90;
  // numeric/S7.8.3_A3.3_T3.js
  ok = ok && 0.e-1 === 0;
  ok = ok && 1.e-1 === 0.1;
  ok = ok && 9.e-1 === 0.9;
  // numeric/S7.8.3_A3.3_T4.js
  ok = ok && 0.E-1 === 0;
  ok = ok && 1.E-1 === 0.1;
  ok = ok && 9.E-1 === 0.9;
  // numeric/S7.8.3_A3.3_T5.js
  ok = ok && 0.e+1 === 0;
  ok = ok && 1.e+1 === 10;
  ok = ok && 9.e+1 === 90;
  // numeric/S7.8.3_A3.3_T6.js
  ok = ok && 0.E+1 === 0;
  ok = ok && 1.E+1 === 10;
  ok = ok && 9.E+1 === 90;
  // numeric/S7.8.3_A3.3_T7.js
  ok = ok && 0.e0 === 0;
  ok = ok && 1.e0 === 1;
  ok = ok && 9.e0 === 9;
  // numeric/S7.8.3_A3.3_T8.js
  ok = ok && 0.E0 === 0;
  ok = ok && 1.E0 === 1;
  ok = ok && 9.E0 === 9;
  // numeric/S7.8.3_A3.4_T1.js
  ok = ok && 0.0e1 === 0;
  ok = ok && 1.1e1 === 11;
  ok = ok && 9.9e1 === 99;
  // numeric/S7.8.3_A3.4_T2.js
  ok = ok && 0.0E1 === 0;
  ok = ok && 1.1E1 === 11;
  ok = ok && 9.9E1 === 99;
  // numeric/S7.8.3_A3.4_T3.js
  ok = ok && 0.0e-1 === 0;
  ok = ok && 1.1e-1 === 0.11;
  ok = ok && 9.9e-1 === 0.99;
  // numeric/S7.8.3_A3.4_T4.js
  ok = ok && 0.0E-1 === 0;
  ok = ok && 1.1E-1 === 0.11;
  ok = ok && 9.9E-1 === 0.99;
  // numeric/S7.8.3_A3.4_T5.js
  ok = ok && 0.0e+1 === 0;
  ok = ok && 1.1e+1 === 11;
  ok = ok && 9.9e+1 === 99;
  // numeric/S7.8.3_A3.4_T6.js
  ok = ok && 0.0E+1 === 0;
  ok = ok && 1.1E+1 === 11;
  ok = ok && 9.9E+1 === 99;
  // numeric/S7.8.3_A3.4_T7.js
  ok = ok && 0.0e0 === 0.0;
  ok = ok && 1.1e0 === 1.1;
  ok = ok && 9.9e0 === 9.9;
  // numeric/S7.8.3_A3.4_T8.js
  ok = ok && 0.0E0 === 0.0;
  ok = ok && 1.1E0 === 1.1;
  ok = ok && 9.9E0 === 9.9;
  // numeric/S7.8.3_A4.2_T1.js
  ok = ok && 0e01 === 0;
  ok = ok && 1e01 === 10;
  ok = ok && 9e01 === 90;
  // numeric/S7.8.3_A4.2_T2.js
  ok = ok && 0E01 === 0;
  ok = ok && 1E01 === 10;
  ok = ok && 9E01 === 90;
  // numeric/S7.8.3_A4.2_T3.js
  ok = ok && 0e-01 === 0;
  ok = ok && 1e-01 === 0.1;
  ok = ok && 9e-01 === 0.9;
  // numeric/S7.8.3_A4.2_T4.js
  ok = ok && 0E-01 === 0;
  ok = ok && 1E-01 === 0.1;
  ok = ok && 9E-01 === 0.9;
  // numeric/S7.8.3_A4.2_T5.js
  ok = ok && 0e+01 === 0;
  ok = ok && 1e+01 === 10;
  ok = ok && 9e+01 === 90;
  // numeric/S7.8.3_A4.2_T6.js
  ok = ok && 0E+01 === 0;
  ok = ok && 1E+01 === 10;
  ok = ok && 9E+01 === 90;
  // numeric/S7.8.3_A4.2_T7.js
  ok = ok && 0e00 === 0;
  ok = ok && 1e00 === 1;
  ok = ok && 9e00 === 9;
  // numeric/S7.8.3_A4.2_T8.js
  ok = ok && 0E00 === 0;
  ok = ok && 1E00 === 1;
  ok = ok && 9E00 === 9;
  return ok;
}
