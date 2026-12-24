// TypeScript 7.1.2 crashes in getSourceFile when the text up to the end of a number literal has fewer bytes
// than String(value) has characters (M2 design "A crash of the compiler").
import { SyntaxKind } from "typescript/ast";
import { createScanner } from "typescript/ast/scanner";

// The longest String(value) that was seen. Text behind this many characters cannot be too short for a number.
const LONGEST = 24;

/** In front of a text that only the compiler reads, so that every number literal stands far enough from the start. */
export const PADDING = " ".repeat(LONGEST);

/** Looks only at the tokens that start in the first 24 UTF-16 units. */
export function crashesCompiler(text: string): boolean {
  // The compiler reads the file without a byte order mark.
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const scanner = createScanner(true, undefined, source);
  while (scanner.scan() !== SyntaxKind.EndOfFile && scanner.getTokenStart() < LONGEST) {
    if (scanner.getToken() === SyntaxKind.NumericLiteral &&
      Buffer.byteLength(source.slice(0, scanner.getTokenEnd())) < String(Number(scanner.getTokenValue())).length) return true;
  }
  return false;
}
