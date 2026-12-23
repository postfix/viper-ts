// The values with which the number rules are compared with Node, and how a clause claims one (M2 design
// "Backend tests").

const SMALLEST_NORMAL = 2 ** -1022;
const { MIN_VALUE, MAX_VALUE } = Number;

export const VALUES: number[] = [
  NaN, 0, -0, 1, -1, 0.1, 0.2, 3, 5, 2 ** 53, 2 ** 53 + 2, Infinity, -Infinity, MIN_VALUE, -MIN_VALUE,
  SMALLEST_NORMAL, SMALLEST_NORMAL - MIN_VALUE, MAX_VALUE, -MAX_VALUE,
];

/** A number as TypeScript text. */
export function written(value: number): string {
  if (Number.isNaN(value)) return '(0 / 0)';
  if (Math.abs(value) === Infinity) return value > 0 ? '1e400' : '-1e400';
  return Object.is(value, -0) ? '-0' : String(value);
}

/** The claim that `e` has exactly this value. `===` alone cannot confirm NaN and does not see the sign of a zero. */
export function exact(e: string, value: number | boolean): string {
  if (typeof value === 'boolean') return `(${e}) === ${value}`;
  if (Number.isNaN(value)) return `(${e}) !== (${e})`;
  if (value === 0) return `(${e}) === 0 && 1 / (${e}) === 1 / (${written(value)})`;
  return `(${e}) === ${written(value)}`;
}

/** A value that `e` does not have when it has `value`. */
export function other(value: number | boolean): number | boolean {
  if (typeof value === 'boolean') return !value;
  if (Number.isNaN(value)) return 1;
  if (value === 0) return -value;
  if (Math.abs(value) === Infinity) return 0;
  return value / 2 || 1;
}
