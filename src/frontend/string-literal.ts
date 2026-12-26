// The value of a string literal, decoded from its source text (doc/viper-ts-strings-design.md, "Literal
// values"). The compiler's own reading is compared with it, so no transport can turn two values into one.

/** The limit of the design. */
export const MAX_STRING_LITERAL = 1000;

/** Why the literal is refused, or undefined. `source` has the quotes; `read` is what the compiler made of it. */
export function stringLiteralProblem(source: string, read: string): string | undefined {
  const value = stringLiteralValue(source);
  if (value.length > MAX_STRING_LITERAL) return `a string literal longer than ${MAX_STRING_LITERAL} UTF-16 code units`;
  return value === read ? undefined : 'the compiler reads a string literal as another value';
}

// One unit of the source each, after a backslash.
const CONTROL: Record<string, string> = { b: '\b', t: '\t', n: '\n', v: '\v', f: '\f', r: '\r' };

// An escape sequence, a line continuation, or a unit that stands for itself. Without the `u` flag, so that
// each unit of a surrogate pair is one character, as everywhere in a string. LF and CR cannot stand unescaped.
const PART = /\\(?:x([0-9A-Fa-f]{2})|u([0-9A-Fa-f]{4})|u\{([0-9A-Fa-f]+)\}|(0)(?![0-9])|(\r\n|[\n\r\u2028\u2029])|([^0-9xu\n\r\u2028\u2029]))|([^\\\n\r])/y;

/** `source` is the whole literal with its quotes. Throws TypeError on a text that strict code refuses. */
export function stringLiteralValue(source: string): string {
  const refused = () => new TypeError('not a string literal of strict code');
  const quote = source[0];
  if ((quote !== '"' && quote !== "'") || source.length < 2 || source.at(-1) !== quote) throw refused();
  const body = source.slice(1, -1);
  let value = '';
  for (let at = 0; at < body.length; at = PART.lastIndex) {
    PART.lastIndex = at;
    const found = PART.exec(body);
    if (!found) throw refused();
    const [, two, four, braced, zero, lineEnd, single, plain] = found;
    const hex = two ?? four;
    if (hex !== undefined) value += String.fromCharCode(Number(`0x${hex}`));
    else if (braced !== undefined) {
      const point = Number(`0x${braced}`);
      if (point > 0x10ffff) throw refused();
      value += String.fromCodePoint(point);
    } else if (zero !== undefined) value += '\0';
    else if (single !== undefined) value += CONTROL[single] ?? single;
    else if (lineEnd === undefined) {
      if (plain === quote) throw refused();
      value += plain!;
    }
  }
  return value;
}
