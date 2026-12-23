// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2019 Leo Balter. All rights reserved.
//   literals/bigint/numeric-separators/numeric-separator-literal-bil-bd-nsl-bd.js
//   literals/bigint/numeric-separators/numeric-separator-literal-bil-bd-nsl-bds.js
//   literals/bigint/numeric-separators/numeric-separator-literal-bil-bds-nsl-bd.js
//   literals/bigint/numeric-separators/numeric-separator-literal-bil-bds-nsl-bds.js
//   literals/bigint/numeric-separators/numeric-separator-literal-dd-nsl-dd-one-of.js
//   literals/bigint/numeric-separators/numeric-separator-literal-dds-nsl-dd.js
//   literals/bigint/numeric-separators/numeric-separator-literal-hil-hd-nsl-hd.js
//   literals/bigint/numeric-separators/numeric-separator-literal-hil-hd-nsl-hds.js
//   literals/bigint/numeric-separators/numeric-separator-literal-hil-hds-nsl-hd.js
//   literals/bigint/numeric-separators/numeric-separator-literal-hil-hds-nsl-hds.js
//   literals/bigint/numeric-separators/numeric-separator-literal-hil-od-nsl-od-one-of.js
//   literals/bigint/numeric-separators/numeric-separator-literal-nzd-nsl-dd-one-of.js
//   literals/bigint/numeric-separators/numeric-separator-literal-nzd-nsl-dd.js
//   literals/bigint/numeric-separators/numeric-separator-literal-nzd-nsl-dds.js
//   literals/bigint/numeric-separators/numeric-separator-literal-oil-od-nsl-od-one-of.js
//   literals/bigint/numeric-separators/numeric-separator-literal-oil-od-nsl-od.js
//   literals/bigint/numeric-separators/numeric-separator-literal-oil-od-nsl-ods.js
//   literals/bigint/numeric-separators/numeric-separator-literal-oil-ods-nsl-od.js
//   literals/bigint/numeric-separators/numeric-separator-literal-oil-ods-nsl-ods.js
//   literals/bigint/numeric-separators/numeric-separator-literal-sign-minus-dds-nsl-dd.js
export function f(): boolean {
  let ok = true;
  // numeric-separators/numeric-separator-literal-bil-bd-nsl-bd.js
  ok = ok && 0b0_1n === 0b01n;
  ok = ok && 0B0_1n === 0B01n;
  // numeric-separators/numeric-separator-literal-bil-bd-nsl-bds.js
  ok = ok && 0b0_10n === 0b010n;
  ok = ok && 0B0_10n === 0B010n;
  // numeric-separators/numeric-separator-literal-bil-bds-nsl-bd.js
  ok = ok && 0b01_0n === 0b010n;
  ok = ok && 0B01_0n === 0B010n;
  // numeric-separators/numeric-separator-literal-bil-bds-nsl-bds.js
  ok = ok && 0b01_00n === 0b0100n;
  ok = ok && 0B01_00n === 0B0100n;
  // numeric-separators/numeric-separator-literal-dd-nsl-dd-one-of.js
  ok = ok && 1_0n === 10n;
  ok = ok && 1_1n === 11n;
  ok = ok && 1_2n === 12n;
  // numeric-separators/numeric-separator-literal-dds-nsl-dd.js
  ok = ok && 123456789_0n === 1234567890n;
  ok = ok && 123456789_1n === 1234567891n;
  ok = ok && 123456789_2n === 1234567892n;
  // numeric-separators/numeric-separator-literal-hil-hd-nsl-hd.js
  ok = ok && 0x0_1n === 0x01n;
  ok = ok && 0X0_1n === 0X01n;
  // numeric-separators/numeric-separator-literal-hil-hd-nsl-hds.js
  ok = ok && 0x0_10n === 0x010n;
  ok = ok && 0X0_10n === 0X010n;
  // numeric-separators/numeric-separator-literal-hil-hds-nsl-hd.js
  ok = ok && 0x01_0n === 0x010n;
  ok = ok && 0X01_0n === 0X010n;
  // numeric-separators/numeric-separator-literal-hil-hds-nsl-hds.js
  ok = ok && 0x01_00n === 0x0100n;
  ok = ok && 0X01_00n === 0X0100n;
  // numeric-separators/numeric-separator-literal-hil-od-nsl-od-one-of.js
  ok = ok && 0x0_0n === 0x00n;
  ok = ok && 0x1_1n === 0x11n;
  ok = ok && 0x2_2n === 0x22n;
  // numeric-separators/numeric-separator-literal-nzd-nsl-dd-one-of.js
  ok = ok && 1_0n === 10n;
  ok = ok && 1_1n === 11n;
  ok = ok && 2_2n === 22n;
  // numeric-separators/numeric-separator-literal-nzd-nsl-dd.js
  ok = ok && 1_1n === 11n;
  // numeric-separators/numeric-separator-literal-nzd-nsl-dds.js
  ok = ok && 1_0123456789n === 10123456789n;
  // numeric-separators/numeric-separator-literal-oil-od-nsl-od-one-of.js
  ok = ok && 0o0_0n === 0o00n;
  ok = ok && 0o1_1n === 0o11n;
  ok = ok && 0o2_2n === 0o22n;
  // numeric-separators/numeric-separator-literal-oil-od-nsl-od.js
  ok = ok && 0o0_1n === 0o01n;
  ok = ok && 0O0_1n === 0O01n;
  // numeric-separators/numeric-separator-literal-oil-od-nsl-ods.js
  ok = ok && 0o0_10n === 0o010n;
  ok = ok && 0O0_10n === 0O010n;
  // numeric-separators/numeric-separator-literal-oil-ods-nsl-od.js
  ok = ok && 0o01_0n === 0o010n;
  ok = ok && 0O01_0n === 0O010n;
  // numeric-separators/numeric-separator-literal-oil-ods-nsl-ods.js
  ok = ok && 0o01_00n === 0o0100n;
  ok = ok && 0O01_00n === 0O0100n;
  // numeric-separators/numeric-separator-literal-sign-minus-dds-nsl-dd.js
  ok = ok && -123456789_0n === -1234567890n;
  ok = ok && -123456789_1n === -1234567891n;
  ok = ok && -123456789_2n === -1234567892n;
  return ok;
}
