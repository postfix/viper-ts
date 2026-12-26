// Faults of semantics/bits.vpr. tests/unit/bits.test.ts sees each in Node, and Silicon is asked about one for each function.

// The claims of one function, the text of bits.vpr that is changed, and its new text.
export const FAULTS: [string, string, string, string][] = [
  ['AND is OR', 'js_bit_and', 'js_int32_and(a: JSInt32, b: JSInt32): JSInt32 interpretation "bvand"', 'js_int32_and(a: JSInt32, b: JSInt32): JSInt32 interpretation "bvor"'],
  ['OR is XOR', 'js_bit_or', 'js_int32_or(a: JSInt32, b: JSInt32): JSInt32 interpretation "bvor"', 'js_int32_or(a: JSInt32, b: JSInt32): JSInt32 interpretation "bvxor"'],
  ['XOR is OR', 'js_bit_xor', 'interpretation "bvxor"', 'interpretation "bvor"'],
  ['NOT is negation', 'js_bit_not', 'interpretation "bvnot"', 'interpretation "bvneg"'],
  ['<< is a right shift', 'js_shift_left', 'interpretation "bvshl"\n  function js_int32_ashr', 'interpretation "bvlshr"\n  function js_int32_ashr'],
  ['>> fills with zeros', 'js_shift_right', 'interpretation "bvashr"', 'interpretation "bvlshr"'],
  ['>>> keeps the sign', 'js_shift_right_unsigned', 'JSInt32 interpretation "bvlshr"', 'JSInt32 interpretation "bvashr"'],
  ['>>> read as signed', 'js_shift_right_unsigned', '"(_ to_fp_unsigned 11 53) RNE"', '"(_ to_fp 11 53) RNE"'],
  ['a result read as unsigned', 'js_bit_or', '"(_ to_fp 11 53) RNE"', '"(_ to_fp_unsigned 11 53) RNE"'],
  ['a count of 6 bits', 'js_shift_left', 'js_int32_shl(js_to_int32(a), js_int32_and(js_to_int32(b), js_bv32(31)))', 'js_int32_shl(js_to_int32(a), js_int32_and(js_to_int32(b), js_bv32(63)))'],
  ['the last exponent of the low bits left out', 'js_bit_not', 'js_bits64(1107)', 'js_bits64(1106)'],
  ['a negative number not negated', 'js_bit_not', 'js_int32_neg(js_int32_magnitude(b))', 'js_int32_magnitude(b)'],
  ['the leading 1 of the significand left out', 'js_bit_not', 'js_bits64(4503599627370496))) in', 'js_bits64(0))) in'],
];

