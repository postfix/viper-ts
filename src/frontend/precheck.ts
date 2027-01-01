// TypeScript 7.1.2 crashes in getSourceFile when the text up to the end of a number literal has fewer bytes
// than String(value) has characters (M2 design "A crash of the compiler").
import { SyntaxKind, type Node, type SourceFile } from "typescript/ast";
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

// The nodes whose text can look like a comment and is none.
const LITERALS = new Set([
  SyntaxKind.StringLiteral, SyntaxKind.NoSubstitutionTemplateLiteral, SyntaxKind.TemplateHead, SyntaxKind.TemplateMiddle,
  SyntaxKind.TemplateTail, SyntaxKind.RegularExpressionLiteral, SyntaxKind.JsxText,
]);

/**
 * Finds the first `@ts-ignore`, `@ts-expect-error`, or `@ts-nocheck` directive in a comment of the file. Where the
 * literals stand is what the compiler parsed, so nothing here guesses whether a `/` divides or begins a regular
 * expression: with the literals blanked, every `//` and `/*` of the text begins a comment.
 */
export function hidingDirectiveInSource(file: SourceFile): { kind: string; text: string; start: number; end: number } | undefined {
  const { text } = file;
  if (!/@ts-(ignore|expect-error|nocheck)/i.test(text)) return undefined;
  const literals: [number, number][] = [];
  const todo: Node[] = [file];
  for (let node = todo.pop(); node; node = todo.pop()) {
    // Of the text of a JSX element, what looks like trivia in front of it is text.
    if (LITERALS.has(node.kind)) literals.push([node.kind === SyntaxKind.JsxText ? node.pos : node.getStart(file), node.end]);
    node.forEachChild((child) => { todo.push(child); });
  }
  literals.sort((a, b) => a[0] - b[0]);
  let code = "";
  let done = 0;
  for (const [start, end] of literals) {
    if (start < done) continue;
    code += text.slice(done, start) + "_".repeat(end - start);
    done = end;
  }
  code += text.slice(done);
  for (const { 0: comment, index } of code.matchAll(/\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?(?:\*\/|$)/g)) {
    for (const hit of comment.matchAll(/@ts-(ignore|expect-error|nocheck)/gi)) {
      let start = hit.index;
      while (start > 0 && /[\s/*]/.test(comment[start - 1]!)) start -= 1;
      if (start === 0 || /[\n\r\u2028\u2029]|\/[/*]/.test(comment.slice(start, hit.index))) {
        return { kind: hit[1]!, text: hit[0], start: index + hit.index, end: index + hit.index + hit[0].length };
      }
    }
  }
  return undefined;
}
