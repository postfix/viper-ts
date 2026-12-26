// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/built-ins/Math/ and their notices:
// Copyright (C) 2016 the V8 project authors. All rights reserved.
//   E/value.js
//   LN10/value.js
//   LN2/value.js
//   LOG10E/value.js
//   LOG2E/value.js
//   PI/value.js
//   SQRT1_2/value.js
//   SQRT2/value.js
// Copyright 2009 the Sputnik authors.  All rights reserved.
//   sqrt/S15.8.2.17_A1.js
//   sqrt/S15.8.2.17_A2.js
//   sqrt/S15.8.2.17_A3.js
//   sqrt/S15.8.2.17_A4.js
//   sqrt/S15.8.2.17_A5.js
// Copyright 2024 Michael Ficarra. All rights reserved.
//   sqrt/results.js
export function f(): boolean {
  let ok = true;
  // E/value.js
  ok = ok && Math.E === Math.E;
  // LN10/value.js
  ok = ok && Math.LN10 === Math.LN10;
  // LN2/value.js
  ok = ok && Math.LN2 === Math.LN2;
  // LOG10E/value.js
  ok = ok && Math.LOG10E === Math.LOG10E;
  // LOG2E/value.js
  ok = ok && Math.LOG2E === Math.LOG2E;
  // PI/value.js
  ok = ok && Math.PI === Math.PI;
  // SQRT1_2/value.js
  ok = ok && Math.SQRT1_2 === Math.SQRT1_2;
  // SQRT2/value.js
  ok = ok && Math.SQRT2 === Math.SQRT2;
  // sqrt/S15.8.2.17_A1.js
  ok = ok && Math.sqrt(0 / 0) !== Math.sqrt(0 / 0);
  // sqrt/S15.8.2.17_A2.js
  ok = ok && Math.sqrt(-0.000000000000001) !== Math.sqrt(-0.000000000000001);
  ok = ok && Math.sqrt(-1) !== Math.sqrt(-1);
  ok = ok && Math.sqrt(-1 / 0) !== Math.sqrt(-1 / 0);
  // sqrt/S15.8.2.17_A3.js
  ok = ok && 1 / Math.sqrt(0) === 1 / 0;
  // sqrt/S15.8.2.17_A4.js
  ok = ok && 1 / Math.sqrt(-0) === 1 / -0;
  // sqrt/S15.8.2.17_A5.js
  ok = ok && Math.sqrt(1 / 0) === 1 / 0;
  // sqrt/results.js
  ok = ok && Math.sqrt(2.6364218206773287) === 1.6237061990019404;
  ok = ok && Math.sqrt(6.093135406384165) === 2.4684277194976088;
  ok = ok && Math.sqrt(0.5577847536359243) === 0.7468498869491274;
  ok = ok && Math.sqrt(18.826149681104784) === 4.33891111698601;
  ok = ok && Math.sqrt(51.0071358534849) === 7.141928020743761;
  ok = ok && Math.sqrt(0.09916483871835496) === 0.31490449142296295;
  return ok;
}
