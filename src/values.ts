// The types of a value, and the bits of a number. This file imports nothing, so that code which runs
// before the tools are checked can use it.

// Design "Limits of one target": the record parameters of a target, and their modeled fields together, each shared
// type counted for each parameter. verify ends a target that has more, and a receipt claims no more.
export const MAX_ARRAYS = 16;
export const MAX_RECORD_PARAMETERS = 256;
export const MAX_RECORD_FIELDS = 4096;

export const VALUE_TYPES = ['bigint', 'boolean', 'number', 'string'] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

/** A value that is of no base type. */
export type Nullish = 'null' | 'undefined';
/** The static type of a value that is of a base type, `null` or `undefined`. */
export type Nullable = `${ValueType}?`;
/** The static type of a variable or an expression that is no record; `nullish` is that of `null` and `undefined`. */
export type ScalarType = ValueType | Nullable | 'nullish';

/** The static type of an array, by that of its elements (doc/viper-ts-m6-design.md). */
type NullishDomain = Nullish | 'null,undefined';
export type ElementType = ValueType | Nullable | "record";
export type ArrayKind = `${ValueType | "record"}[]` | `string:${string}[]` | `${ValueType}|${NullishDomain}[]`;
export const isArray = (type: string): type is ArrayKind => type.endsWith('[]');
export const elementOf = (type: ArrayKind): ValueType | "record" => type.slice(0, -2).split(/[:|]/, 1)[0] as ValueType | "record";
export const arrayOf = (element: ValueType | "record", literals?: readonly string[], nullable?: readonly Nullish[]): ArrayKind =>
  `${domainType(element, literals, nullable)}[]` as ArrayKind;
export const elementLiteralsOf = (type: ArrayKind): string[] | undefined =>
  type.startsWith('string:') ? type.slice('string:'.length, -2).split('|', 1)[0]!.split(',') : undefined;
export const elementNullablesOf = (type: ArrayKind): readonly Nullish[] | undefined => {
  const separator = type.indexOf('|');
  return separator < 0 ? undefined : type.slice(separator + 1, -2).split(',') as Nullish[];
};
export const elementTypeOf = (type: ArrayKind): ElementType => {
  const element = elementOf(type);
  return element !== "record" && type.includes('|') ? `${element}?` : element;
};

/** Two array domains can own the same nonempty storage if they share an element value. */
export function arrayDomainsOverlap(left: ArrayKind, right: ArrayKind): boolean {
  const leftLiterals = elementLiteralsOf(left);
  const rightLiterals = elementLiteralsOf(right);
  if (elementOf(left) === elementOf(right) &&
      (!leftLiterals || !rightLiterals || leftLiterals.some((literal) => rightLiterals.includes(literal)))) return true;
  const nullable = elementNullablesOf(right);
  return elementNullablesOf(left)?.some((value) => nullable?.includes(value)) ?? false;
}

export const isNullish = (type: string): type is Nullish => type === 'null' || type === 'undefined';
export const isTagged = (type: string): boolean => type === 'nullish' || type.endsWith('?');
/** The base type of a nullable type, or the type itself. */
export const baseOf = (type: ScalarType): ValueType | 'nullish' => type.replace('?', '') as ValueType | 'nullish';

/** A key for a declared domain, including its sorted string literals and nullish values. */
export const domainType = (type: string, literals?: readonly string[], nullable?: readonly Nullish[]) =>
  `${type}${literals ? `:${literals.join()}` : ''}${nullable ? `|${nullable.join()}` : ''}`;

/** A value as every file holds it. A number is the 16 lowercase hex digits of its bits, big-endian. */
export type Value =
  | { type: 'bigint'; value: string }
  | { type: 'boolean'; value: boolean }
  | { type: 'number'; value: string }
  | { type: 'string'; value: string }
  | { type: 'null' }
  | { type: 'undefined' };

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

// A string travels as four hex digits for each UTF-16 code unit, unit by unit, so that a lone surrogate stays
// as it is.
export function stringText(value: string): string {
  let text = '';
  for (let i = 0; i < value.length; i++) text += value.charCodeAt(i).toString(16).padStart(4, '0');
  return text;
}

/** `text` is a whole number of groups of four lowercase hex digits, as the schemas will require. */
export function stringOf(text: string): string {
  let value = '';
  for (let i = 0; i < text.length; i += 4) value += String.fromCharCode(Number(`0x${text.slice(i, i + 4)}`));
  return value;
}
