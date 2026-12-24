// Adapted from Test262 (https://github.com/tc39/test262), commit 3bdf15a6e251c469fea90cc613486b84272785a7.
// BSD license: corpus/test262-LICENSE. Files under test/language/ and their notices:
// Copyright (C) 2017 the V8 project authors. All rights reserved.
//   literals/numeric/numeric-separators/numeric-separator-literal-bil-bd-nsl-bd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-bil-bd-nsl-bds.js
//   literals/numeric/numeric-separators/numeric-separator-literal-bil-bds-nsl-bd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-bil-bds-nsl-bds.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dd-dot-dd-ep-sign-minus-dd-nsl-dd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dd-dot-dd-ep-sign-minus-dds-nsl-dd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dd-dot-dd-ep-sign-plus-dd-nsl-dd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dd-dot-dd-ep-sign-plus-dds-nsl-dd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dd-nsl-dd-one-of.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dds-dot-dd-nsl-dd-ep-dd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dds-nsl-dd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dot-dd-nsl-dd-ep.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dot-dd-nsl-dds-ep.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dot-dds-nsl-dd-ep.js
//   literals/numeric/numeric-separators/numeric-separator-literal-dot-dds-nsl-dds-ep.js
//   literals/numeric/numeric-separators/numeric-separator-literal-hil-hd-nsl-hd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-hil-hd-nsl-hds.js
//   literals/numeric/numeric-separators/numeric-separator-literal-hil-hds-nsl-hd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-hil-hds-nsl-hds.js
//   literals/numeric/numeric-separators/numeric-separator-literal-hil-od-nsl-od-one-of.js
//   literals/numeric/numeric-separators/numeric-separator-literal-nzd-nsl-dd-one-of.js
//   literals/numeric/numeric-separators/numeric-separator-literal-nzd-nsl-dd.js
//   literals/numeric/numeric-separators/numeric-separator-literal-nzd-nsl-dds.js
//   literals/numeric/numeric-separators/numeric-separator-literal-oil-od-nsl-od-one-of.js
//   literals/numeric/numeric-separators/numeric-separator-literal-oil-od-nsl-od.js
//   literals/numeric/numeric-separators/numeric-separator-literal-oil-od-nsl-ods.js
//   literals/numeric/numeric-separators/numeric-separator-literal-oil-ods-nsl-od.js
//   literals/numeric/numeric-separators/numeric-separator-literal-oil-ods-nsl-ods.js
//   literals/numeric/numeric-separators/numeric-separator-literal-sign-minus-dds-nsl-dd.js
export function f(): boolean {
  let ok = true;
  // numeric-separators/numeric-separator-literal-bil-bd-nsl-bd.js
  ok = ok && 0b0_1 === 0b01;
  ok = ok && 0B0_1 === 0B01;
  // numeric-separators/numeric-separator-literal-bil-bd-nsl-bds.js
  ok = ok && 0b0_10 === 0b010;
  ok = ok && 0B0_10 === 0B010;
  // numeric-separators/numeric-separator-literal-bil-bds-nsl-bd.js
  ok = ok && 0b01_0 === 0b010;
  ok = ok && 0B01_0 === 0B010;
  // numeric-separators/numeric-separator-literal-bil-bds-nsl-bds.js
  ok = ok && 0b01_00 === 0b0100;
  ok = ok && 0B01_00 === 0B0100;
  // numeric-separators/numeric-separator-literal-dd-dot-dd-ep-sign-minus-dd-nsl-dd.js
  ok = ok && 1.0e-1_0 === 1.0e-10;
  // numeric-separators/numeric-separator-literal-dd-dot-dd-ep-sign-minus-dds-nsl-dd.js
  ok = ok && 1.0e-10_0 === 1.0e-100;
  // numeric-separators/numeric-separator-literal-dd-dot-dd-ep-sign-plus-dd-nsl-dd.js
  ok = ok && 1.0e+1_0 === 1.0e+10;
  // numeric-separators/numeric-separator-literal-dd-dot-dd-ep-sign-plus-dds-nsl-dd.js
  ok = ok && 1.0e+10_0 === 1.0e+100;
  // numeric-separators/numeric-separator-literal-dd-nsl-dd-one-of.js
  ok = ok && 1_0 === 10;
  ok = ok && 1_1 === 11;
  ok = ok && 1_9 === 19;
  // numeric-separators/numeric-separator-literal-dds-dot-dd-nsl-dd-ep-dd.js
  ok = ok && 10.00_01e2 === 10.0001e2;
  // numeric-separators/numeric-separator-literal-dds-nsl-dd.js
  ok = ok && 123456789_0 === 1234567890;
  ok = ok && 123456789_1 === 1234567891;
  ok = ok && 123456789_9 === 1234567899;
  // numeric-separators/numeric-separator-literal-dot-dd-nsl-dd-ep.js
  ok = ok && .0_1e2 === .01e2;
  // numeric-separators/numeric-separator-literal-dot-dd-nsl-dds-ep.js
  ok = ok && .1_01e2 === .101e2;
  // numeric-separators/numeric-separator-literal-dot-dds-nsl-dd-ep.js
  ok = ok && .10_1e2 === .101e2;
  // numeric-separators/numeric-separator-literal-dot-dds-nsl-dds-ep.js
  ok = ok && .00_01e2 === .0001e2;
  // numeric-separators/numeric-separator-literal-hil-hd-nsl-hd.js
  ok = ok && 0x0_1 === 0x01;
  ok = ok && 0X0_1 === 0X01;
  // numeric-separators/numeric-separator-literal-hil-hd-nsl-hds.js
  ok = ok && 0x0_10 === 0x010;
  ok = ok && 0X0_10 === 0X010;
  // numeric-separators/numeric-separator-literal-hil-hds-nsl-hd.js
  ok = ok && 0x01_0 === 0x010;
  ok = ok && 0X01_0 === 0X010;
  // numeric-separators/numeric-separator-literal-hil-hds-nsl-hds.js
  ok = ok && 0x01_00 === 0x0100;
  ok = ok && 0X01_00 === 0X0100;
  // numeric-separators/numeric-separator-literal-hil-od-nsl-od-one-of.js
  ok = ok && 0x0_0 === 0x00;
  ok = ok && 0x1_1 === 0x11;
  ok = ok && 0xF_F === 0xFF;
  // numeric-separators/numeric-separator-literal-nzd-nsl-dd-one-of.js
  ok = ok && 1_0 === 10;
  ok = ok && 1_1 === 11;
  ok = ok && 9_9 === 99;
  // numeric-separators/numeric-separator-literal-nzd-nsl-dd.js
  ok = ok && 1_1 === 11;
  // numeric-separators/numeric-separator-literal-nzd-nsl-dds.js
  ok = ok && 1_0123456789 === 10123456789;
  // numeric-separators/numeric-separator-literal-oil-od-nsl-od-one-of.js
  ok = ok && 0o0_0 === 0o00;
  ok = ok && 0o1_1 === 0o11;
  ok = ok && 0o7_7 === 0o77;
  // numeric-separators/numeric-separator-literal-oil-od-nsl-od.js
  ok = ok && 0o0_1 === 0o01;
  ok = ok && 0O0_1 === 0O01;
  // numeric-separators/numeric-separator-literal-oil-od-nsl-ods.js
  ok = ok && 0o0_10 === 0o010;
  ok = ok && 0O0_10 === 0O010;
  // numeric-separators/numeric-separator-literal-oil-ods-nsl-od.js
  ok = ok && 0o01_0 === 0o010;
  ok = ok && 0O01_0 === 0O010;
  // numeric-separators/numeric-separator-literal-oil-ods-nsl-ods.js
  ok = ok && 0o01_00 === 0o0100;
  ok = ok && 0O01_00 === 0O0100;
  // numeric-separators/numeric-separator-literal-sign-minus-dds-nsl-dd.js
  ok = ok && -123456789_0 === -1234567890;
  ok = ok && -123456789_1 === -1234567891;
  ok = ok && -123456789_9 === -1234567899;
  return ok;
}
