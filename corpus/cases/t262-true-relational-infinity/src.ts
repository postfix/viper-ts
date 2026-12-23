// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright 2009 the Sputnik authors. All rights reserved.
//   expressions/less-than/S11.8.1_A4.5.js expressions/less-than/S11.8.1_A4.6.js
//   expressions/less-than/S11.8.1_A4.7.js expressions/less-than/S11.8.1_A4.8.js
//   expressions/less-than-or-equal/S11.8.3_A4.5.js expressions/less-than-or-equal/S11.8.3_A4.6.js
//   expressions/less-than-or-equal/S11.8.3_A4.7.js expressions/less-than-or-equal/S11.8.3_A4.8.js
//   expressions/greater-than/S11.8.2_A4.5.js expressions/greater-than/S11.8.2_A4.6.js
//   expressions/greater-than/S11.8.2_A4.7.js expressions/greater-than/S11.8.2_A4.8.js
//   expressions/greater-than-or-equal/S11.8.4_A4.5.js
//   expressions/greater-than-or-equal/S11.8.4_A4.6.js
//   expressions/greater-than-or-equal/S11.8.4_A4.7.js
//   expressions/greater-than-or-equal/S11.8.4_A4.8.js
export function f(): boolean {
  let ok = true;
  // less-than/S11.8.1_A4.5.js
  ok = ok && !((1 / 0) < 0);
  ok = ok && !((1 / 0) < 1.1);
  ok = ok && !((1 / 0) < -1.1);
  ok = ok && !((1 / 0) < (-1 / 0));
  ok = ok && !((1 / 0) < 1.7976931348623157e308);
  ok = ok && !((1 / 0) < 5e-324);
  // less-than/S11.8.1_A4.6.js
  ok = ok && (0 < (1 / 0));
  ok = ok && (1.1 < (1 / 0));
  ok = ok && (-1.1 < (1 / 0));
  ok = ok && ((-1 / 0) < (1 / 0));
  ok = ok && (1.7976931348623157e308 < (1 / 0));
  ok = ok && (5e-324 < (1 / 0));
  // less-than/S11.8.1_A4.7.js
  ok = ok && ((-1 / 0) < 0);
  ok = ok && ((-1 / 0) < 1.1);
  ok = ok && ((-1 / 0) < -1.1);
  ok = ok && ((-1 / 0) < (1 / 0));
  ok = ok && ((-1 / 0) < 1.7976931348623157e308);
  ok = ok && ((-1 / 0) < 5e-324);
  // less-than/S11.8.1_A4.8.js
  ok = ok && !(0 < (-1 / 0));
  ok = ok && !(1.1 < (-1 / 0));
  ok = ok && !(-1.1 < (-1 / 0));
  ok = ok && !((1 / 0) < (-1 / 0));
  ok = ok && !(1.7976931348623157e308 < (-1 / 0));
  ok = ok && !(5e-324 < (-1 / 0));
  // less-than-or-equal/S11.8.3_A4.5.js
  ok = ok && !((1 / 0) <= 0);
  ok = ok && !((1 / 0) <= 1.1);
  ok = ok && !((1 / 0) <= -1.1);
  ok = ok && !((1 / 0) <= (-1 / 0));
  ok = ok && !((1 / 0) <= 1.7976931348623157e308);
  ok = ok && !((1 / 0) <= 5e-324);
  // less-than-or-equal/S11.8.3_A4.6.js
  ok = ok && (0 <= (1 / 0));
  ok = ok && (1.1 <= (1 / 0));
  ok = ok && (-1.1 <= (1 / 0));
  ok = ok && ((-1 / 0) <= (1 / 0));
  ok = ok && (1.7976931348623157e308 <= (1 / 0));
  ok = ok && (5e-324 <= (1 / 0));
  // less-than-or-equal/S11.8.3_A4.7.js
  ok = ok && ((-1 / 0) <= 0);
  ok = ok && ((-1 / 0) <= 1.1);
  ok = ok && ((-1 / 0) <= -1.1);
  ok = ok && ((-1 / 0) <= (1 / 0));
  ok = ok && ((-1 / 0) <= 1.7976931348623157e308);
  ok = ok && ((-1 / 0) <= 5e-324);
  // less-than-or-equal/S11.8.3_A4.8.js
  ok = ok && !(0 <= (-1 / 0));
  ok = ok && !(1.1 <= (-1 / 0));
  ok = ok && !(-1.1 <= (-1 / 0));
  ok = ok && !((1 / 0) <= (-1 / 0));
  ok = ok && !(1.7976931348623157e308 <= (-1 / 0));
  ok = ok && !(5e-324 <= (-1 / 0));
  // greater-than/S11.8.2_A4.5.js
  ok = ok && ((1 / 0) > 0);
  ok = ok && ((1 / 0) > 1.1);
  ok = ok && ((1 / 0) > -1.1);
  ok = ok && ((1 / 0) > (-1 / 0));
  ok = ok && ((1 / 0) > 1.7976931348623157e308);
  ok = ok && ((1 / 0) > 5e-324);
  // greater-than/S11.8.2_A4.6.js
  ok = ok && !(0 > (1 / 0));
  ok = ok && !(1.1 > (1 / 0));
  ok = ok && !(-1.1 > (1 / 0));
  ok = ok && !((-1 / 0) > (1 / 0));
  ok = ok && !(1.7976931348623157e308 > (1 / 0));
  ok = ok && !(5e-324 > (1 / 0));
  // greater-than/S11.8.2_A4.7.js
  ok = ok && !((-1 / 0) > 0);
  ok = ok && !((-1 / 0) > 1.1);
  ok = ok && !((-1 / 0) > -1.1);
  ok = ok && !((-1 / 0) > (1 / 0));
  ok = ok && !((-1 / 0) > 1.7976931348623157e308);
  ok = ok && !((-1 / 0) > 5e-324);
  // greater-than/S11.8.2_A4.8.js
  ok = ok && (0 > (-1 / 0));
  ok = ok && (1.1 > (-1 / 0));
  ok = ok && (-1.1 > (-1 / 0));
  ok = ok && ((1 / 0) > (-1 / 0));
  ok = ok && (1.7976931348623157e308 > (-1 / 0));
  ok = ok && (5e-324 > (-1 / 0));
  // greater-than-or-equal/S11.8.4_A4.5.js
  ok = ok && ((1 / 0) >= 0);
  ok = ok && ((1 / 0) >= 1.1);
  ok = ok && ((1 / 0) >= -1.1);
  ok = ok && ((1 / 0) >= (-1 / 0));
  ok = ok && ((1 / 0) >= 1.7976931348623157e308);
  ok = ok && ((1 / 0) >= 5e-324);
  // greater-than-or-equal/S11.8.4_A4.6.js
  ok = ok && !(0 >= (1 / 0));
  ok = ok && !(1.1 >= (1 / 0));
  ok = ok && !(-1.1 >= (1 / 0));
  ok = ok && !((-1 / 0) >= (1 / 0));
  ok = ok && !(1.7976931348623157e308 >= (1 / 0));
  ok = ok && !(5e-324 >= (1 / 0));
  // greater-than-or-equal/S11.8.4_A4.7.js
  ok = ok && !((-1 / 0) >= 0);
  ok = ok && !((-1 / 0) >= 1.1);
  ok = ok && !((-1 / 0) >= -1.1);
  ok = ok && !((-1 / 0) >= (1 / 0));
  ok = ok && !((-1 / 0) >= 1.7976931348623157e308);
  ok = ok && !((-1 / 0) >= 5e-324);
  // greater-than-or-equal/S11.8.4_A4.8.js
  ok = ok && (0 >= (-1 / 0));
  ok = ok && (1.1 >= (-1 / 0));
  ok = ok && (-1.1 >= (-1 / 0));
  ok = ok && ((1 / 0) >= (-1 / 0));
  ok = ok && (1.7976931348623157e308 >= (-1 / 0));
  ok = ok && (5e-324 >= (-1 / 0));
  return ok;
}
