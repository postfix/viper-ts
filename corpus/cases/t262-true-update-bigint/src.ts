// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2017 Josh Wolfe. All rights reserved.
//   expressions/postfix-increment/bigint.js expressions/postfix-decrement/bigint.js
//   expressions/prefix-increment/bigint.js expressions/prefix-decrement/bigint.js
export function f(): boolean {
  let ok = true;
  // postfix-increment/bigint.js
  let c0_0 = 0n;
  c0_0++;
  ok = ok && c0_0 === 1n;
  let c0_1 = -1n;
  c0_1++;
  ok = ok && c0_1 === 0n;
  let c0_2 = 123456n;
  c0_2++;
  ok = ok && c0_2 === 123457n;
  let c0_3 = -123457n;
  c0_3++;
  ok = ok && c0_3 === -123456n;
  let c0_4 = 0x1fffffffffffff00n;
  c0_4++;
  ok = ok && c0_4 === 0x1fffffffffffff01n;
  let c0_5 = -0x1fffffffffffff01n;
  c0_5++;
  ok = ok && c0_5 === -0x1fffffffffffff00n;
  const r0 = { y: 0n };
  r0.y++;
  ok = ok && r0.y === 1n;
  // postfix-decrement/bigint.js
  let c1_0 = 1n;
  c1_0--;
  ok = ok && c1_0 === 0n;
  let c1_1 = 0n;
  c1_1--;
  ok = ok && c1_1 === -1n;
  let c1_2 = 123457n;
  c1_2--;
  ok = ok && c1_2 === 123456n;
  let c1_3 = -123456n;
  c1_3--;
  ok = ok && c1_3 === -123457n;
  let c1_4 = 0x1fffffffffffff01n;
  c1_4--;
  ok = ok && c1_4 === 0x1fffffffffffff00n;
  let c1_5 = -0x1fffffffffffff00n;
  c1_5--;
  ok = ok && c1_5 === -0x1fffffffffffff01n;
  const r1 = { y: 1n };
  r1.y--;
  ok = ok && r1.y === 0n;
  // prefix-increment/bigint.js
  let c2_0 = 0n;
  ++c2_0;
  ok = ok && c2_0 === 1n;
  let c2_1 = -1n;
  ++c2_1;
  ok = ok && c2_1 === 0n;
  let c2_2 = 123456n;
  ++c2_2;
  ok = ok && c2_2 === 123457n;
  let c2_3 = -123457n;
  ++c2_3;
  ok = ok && c2_3 === -123456n;
  let c2_4 = 0x1fffffffffffff00n;
  ++c2_4;
  ok = ok && c2_4 === 0x1fffffffffffff01n;
  let c2_5 = -0x1fffffffffffff01n;
  ++c2_5;
  ok = ok && c2_5 === -0x1fffffffffffff00n;
  const r2 = { y: 0n };
  ++r2.y;
  ok = ok && r2.y === 1n;
  // prefix-decrement/bigint.js
  let c3_0 = 1n;
  --c3_0;
  ok = ok && c3_0 === 0n;
  let c3_1 = 0n;
  --c3_1;
  ok = ok && c3_1 === -1n;
  let c3_2 = 123457n;
  --c3_2;
  ok = ok && c3_2 === 123456n;
  let c3_3 = -123456n;
  --c3_3;
  ok = ok && c3_3 === -123457n;
  let c3_4 = 0x1fffffffffffff01n;
  --c3_4;
  ok = ok && c3_4 === 0x1fffffffffffff00n;
  let c3_5 = -0x1fffffffffffff00n;
  --c3_5;
  ok = ok && c3_5 === -0x1fffffffffffff01n;
  const r3 = { y: 1n };
  --r3.y;
  ok = ok && r3.y === 0n;
  return ok;
}
