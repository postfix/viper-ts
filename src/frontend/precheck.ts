// TypeScript 7.1.2 crashes in getSourceFile when the text up to the end of a number literal has fewer bytes
// than String(value) has characters (M2 design "A crash of the compiler").
import { SyntaxKind } from "typescript/ast";
import { createScanner } from "typescript/ast/scanner";

// The longest String(value) that was seen. Text behind this many characters cannot be too short for a number.
const LONGEST = 24;

/** In front of a text that only the compiler reads, so that every number literal stands far enough from the start. */
export const PADDING = " ".repeat(LONGEST);

// Tokens that can immediately precede a division `/` rather than a regular-expression literal.
const DIVIDE_AFTER = new Set([
  SyntaxKind.Identifier, SyntaxKind.PrivateIdentifier,
  SyntaxKind.NumericLiteral, SyntaxKind.BigIntLiteral, SyntaxKind.StringLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral, SyntaxKind.TemplateTail, SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.CloseParenToken, SyntaxKind.CloseBracketToken,
  SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken,
  SyntaxKind.ThisKeyword, SyntaxKind.TrueKeyword, SyntaxKind.FalseKeyword, SyntaxKind.NullKeyword, SyntaxKind.SuperKeyword,
]);

const isTrivia = (kind: SyntaxKind) =>
  kind === SyntaxKind.SingleLineCommentTrivia || kind === SyntaxKind.MultiLineCommentTrivia ||
  kind === SyntaxKind.WhitespaceTrivia || kind === SyntaxKind.NewLineTrivia;

/** Looks only at the tokens that start in the first 24 UTF-16 units. */
export function crashesCompiler(text: string): boolean {
  // The compiler reads the file without a byte order mark.
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const scanner = createScanner(true, undefined, source);
  let prev: SyntaxKind | undefined;
  const templates: number[] = [];
  for (;;) {
    let token = scanner.scan();
    if (token === SyntaxKind.EndOfFile || scanner.getTokenStart() >= LONGEST) return false;
    if ((token === SyntaxKind.SlashToken || token === SyntaxKind.SlashEqualsToken) && (prev === undefined || !DIVIDE_AFTER.has(prev))) {
      token = scanner.reScanSlashToken();
    } else if (token === SyntaxKind.TemplateHead) {
      templates.push(0);
    } else if (token === SyntaxKind.OpenBraceToken && templates.length > 0) {
      templates[templates.length - 1]! += 1;
    } else if (token === SyntaxKind.CloseBraceToken && templates.length > 0) {
      if (templates[templates.length - 1] === 0) {
        templates.pop();
        token = scanner.reScanTemplateToken(false);
        if (token === SyntaxKind.TemplateMiddle) templates.push(0);
      } else {
        templates[templates.length - 1]! -= 1;
      }
    }
    if (token === SyntaxKind.NumericLiteral &&
      Buffer.byteLength(source.slice(0, scanner.getTokenEnd())) < String(Number(scanner.getTokenValue())).length) return true;
    prev = token;
  }
}

/**
 * Finds the first `@ts-ignore`, `@ts-expect-error`, or `@ts-nocheck` directive in a comment of `text`,
 * ignoring string literals, template literals, and regular-expression literals.
 */
export function hidingDirectiveInSource(text: string): { kind: string; text: string; start: number; end: number } | undefined {
  if (!/@ts-(ignore|expect-error|nocheck)/i.test(text)) return undefined;
  const scanner = createScanner(false, undefined, text);
  let prev: SyntaxKind | undefined;
  const templates: number[] = [];
  for (;;) {
    let token = scanner.scan();
    if (token === SyntaxKind.EndOfFile) return undefined;
    if (token === SyntaxKind.SingleLineCommentTrivia || token === SyntaxKind.MultiLineCommentTrivia) {
      const comment = scanner.getTokenText();
      const tokenStart = scanner.getTokenStart();
      for (const hit of comment.matchAll(/@ts-(ignore|expect-error|nocheck)/gi)) {
        let start = hit.index;
        while (start > 0 && /[\s/*]/.test(comment[start - 1]!)) start -= 1;
        if (start === 0 || /[\n\r\u2028\u2029]|\/[/*]/.test(comment.slice(start, hit.index))) {
          return { kind: hit[1]!, text: hit[0], start: tokenStart + hit.index, end: tokenStart + hit.index + hit[0].length };
        }
      }
      continue;
    }
    if (isTrivia(token)) continue;
    if ((token === SyntaxKind.SlashToken || token === SyntaxKind.SlashEqualsToken) && (prev === undefined || !DIVIDE_AFTER.has(prev))) {
      token = scanner.reScanSlashToken();
    } else if (token === SyntaxKind.TemplateHead) {
      templates.push(0);
    } else if (token === SyntaxKind.OpenBraceToken && templates.length > 0) {
      templates[templates.length - 1]! += 1;
    } else if (token === SyntaxKind.CloseBraceToken && templates.length > 0) {
      if (templates[templates.length - 1] === 0) {
        templates.pop();
        token = scanner.reScanTemplateToken(false);
        if (token === SyntaxKind.TemplateMiddle) templates.push(0);
      } else {
        templates[templates.length - 1]! -= 1;
      }
    }
    prev = token;
  }
}
