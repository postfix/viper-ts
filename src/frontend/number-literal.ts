// Judges a number literal from its source text, and gives its value (M2 design "Literals").

// The limit of the design. It is judged from the positions alone, so that a longer text is never read.
const MAX_LENGTH = 10_000;

export const numberLiteralValue = (text: string): number => Number(text.replaceAll('_', ''));

// ECMAScript lets an engine choose between two readings of a decimal literal with more than 20 significant
// digits: the first 20 digits as they are, or the last of them one higher. `text` has no `_`.
function twoValues(text: string): boolean {
  if (/^0[xob]/i.test(text)) return false;
  const [mantissa, exponent = '0'] = text.split(/e/i) as [string, string?];
  const [whole, fraction = ''] = mantissa.split('.') as [string, string?];
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!/[1-9]/.test(digits.slice(20))) return false;
  const first = BigInt(digits.slice(0, 20));
  const scale = BigInt(exponent) - BigInt(fraction.length) + BigInt(digits.length - 20);
  // Neither is NaN or a zero of the other sign, so Object.is compares the bits.
  return !Object.is(Number(`${first}e${scale}`), Number(`${first + 1n}e${scale}`));
}

/**
 * Why the literal is refused, or undefined. `units` is its length in the source. `printsSeparatedLiterals`
 * is true for a function body whose compile target is missing or below ES2021: there the compiler prints
 * the name Infinity instead of such a literal with `_`, which a parameter of that name would change.
 */
export function numberLiteralProblem(units: number, read: () => string, printsSeparatedLiterals: boolean): string | undefined {
  if (units > MAX_LENGTH) return `a number literal longer than ${MAX_LENGTH} UTF-16 units`;
  const text = read();
  if (twoValues(text.replaceAll('_', ''))) {
    return 'JavaScript engines may read this number in two ways; write it with at most 20 significant digits';
  }
  if (printsSeparatedLiterals && text.includes('_') && numberLiteralValue(text) === Infinity) {
    return 'under this compile target the compiler writes the name Infinity for this number; write it without _';
  }
  return undefined;
}
