// The types of a value, and the bits of a number. This file imports nothing, so that code which runs
// before the tools are checked can use it.

// Design "Limits of one target": the record parameters of a target, and their modeled fields together, each shared
// type counted for each parameter. verify ends a target that has more, and a receipt claims no more.
export const MAX_RECORD_PARAMETERS = 256;
export const MAX_RECORD_FIELDS = 4096;

export const VALUE_TYPES = ['bigint', 'boolean', 'number'] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

/** A value as every file holds it. A number is the 16 lowercase hex digits of its bits, big-endian. */
export type Value =
  | { type: 'bigint'; value: string }
  | { type: 'boolean'; value: boolean }
  | { type: 'number'; value: string };

// The only NaN in any file: JavaScript cannot tell one NaN from another.
const NAN_BITS = 0x7ff8_0000_0000_0000n;

const view = new DataView(new ArrayBuffer(8));

export function numberBits(value: number): bigint {
  if (Number.isNaN(value)) return NAN_BITS;
  view.setFloat64(0, value);
  return view.getBigUint64(0);
}

export const numberText = (value: number): string => numberBits(value).toString(16).padStart(16, '0');

const fromBits = (bits: bigint): number => {
  view.setBigUint64(0, bits);
  return view.getFloat64(0);
};

/** `text` has the form that the schemas require. */
export const numberOf = (text: string): number => fromBits(BigInt(`0x${text}`));

// The bits below the sign order the numbers of one sign by their size.
export function nextHigher(value: number): number {
  if (Number.isNaN(value) || value === Infinity) return value;
  if (value === 0) return Number.MIN_VALUE;
  return fromBits(numberBits(value) + (value > 0 ? 1n : -1n));
}

// -Infinity has itself as next lower, as Infinity has as next higher.
export const nextLower = (value: number): number => -nextHigher(-value);
