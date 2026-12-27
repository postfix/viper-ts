// The exact built-ins of number (doc/viper-ts-builtins-design.md): which names mean those of the library.
import { SyntaxKind, type Identifier, type Node, type PropertyAccessExpression } from 'typescript/ast';
import { SymbolFlags, type Checker } from 'typescript/async';
import { isLibrarySymbol, type IsLibrary } from './math.ts';

/** By global value property: its value and its rule. Neither can be assigned or redefined at run time. */
export const GLOBAL_NUMBERS: Readonly<Record<string, { value: number; rule: string }>> = {
  NaN: { value: NaN, rule: 'global-nan' },
  Infinity: { value: Infinity, rule: 'global-infinity' },
};

/** The predicates of Number, by name: their rule. */
export const NUMBER_PREDICATES: Readonly<Record<string, string>> = {
  isNaN: 'number-is-nan', isFinite: 'number-is-finite', isInteger: 'number-is-integer', isSafeInteger: 'number-is-safe-integer',
};
/** The members that are read, by the global that has them. */
const MEMBERS: Readonly<Record<string, readonly string[]>> = {
  Number: [...Object.keys(NUMBER_PREDICATES), 'MAX_SAFE_INTEGER'], Object: ['is'],
};

const named = (text: string) => Object.hasOwn(GLOBAL_NUMBERS, text);

// The access of which `node`, an identifier `Number` or `Object`, is the object.
function memberAccess(node: Identifier): PropertyAccessExpression | undefined {
  const access = node.parent as PropertyAccessExpression;
  return access.kind === SyntaxKind.PropertyAccessExpression && access.expression === node ? access : undefined;
}

/**
 * The positions of the identifiers under `root` that mean a global value of the library, and of each `Number`
 * that means the library's, in front of a member. A member that is read must be one that only the library declares;
 * any other is marked too, so that the refusal names the member.
 */
export async function libraryGlobals(checker: Checker, isLibrary: IsLibrary, root: Node): Promise<Set<number>> {
  const found: Identifier[] = [];
  const todo: Node[] = [root];
  for (let node = todo.pop(); node; node = todo.pop()) {
    const { text } = node as Identifier;
    if (node.kind === SyntaxKind.Identifier && (named(text) || Object.hasOwn(MEMBERS, text) && memberAccess(node as Identifier))) {
      found.push(node as Identifier);
    }
    node.forEachChild((child) => { todo.push(child); });
  }
  if (found.length === 0) return new Set();
  const symbols = await checker.getSymbolAtLocation(found);
  const result = new Set<number>();
  // `{ NaN }` names a property, and its value is the variable behind it.
  for (const [i, node] of found.entries()) {
    const { parent } = node;
    if (parent.kind === SyntaxKind.ShorthandPropertyAssignment) symbols[i] = await checker.getShorthandAssignmentValueSymbol(parent);
  }
  for (const [i, node] of found.entries()) {
    if (!await isLibrarySymbol(symbols[i], node.text, isLibrary)) continue;
    if (Object.hasOwn(MEMBERS, node.text)) {
      const { name } = memberAccess(node)!;
      const { text: member } = name as Identifier;
      if (MEMBERS[node.text]!.includes(member) && !await isLibrarySymbol(await checker.getSymbolAtLocation(name), member, isLibrary)) continue;
    }
    result.add(node.pos);
  }
  return result;
}

/**
 * The global values, and the members as `Number.isNaN`, that a clause of the function `at` can name: what the
 * compiler reads there is that of the library.
 */
export async function globalsAt(checker: Checker, isLibrary: IsLibrary, at: Node): Promise<string[]> {
  const found: string[] = [];
  for (const name of Object.keys(GLOBAL_NUMBERS)) {
    const symbol = await checker.resolveName(name, SymbolFlags.Value | SymbolFlags.Alias, at);
    if (await isLibrarySymbol(symbol, name, isLibrary)) found.push(name);
  }
  for (const [global, members] of Object.entries(MEMBERS)) {
    const symbol = await checker.resolveName(global, SymbolFlags.Value | SymbolFlags.Alias, at);
    if (!symbol || !await isLibrarySymbol(symbol, global, isLibrary)) continue;
    const type = await checker.getTypeOfSymbol(symbol);
    for (const name of members) {
      if (await isLibrarySymbol(await type?.getProperty(name), name, isLibrary)) found.push(`${global}.${name}`);
    }
  }
  return found;
}
