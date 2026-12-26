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
/** The members of Number that are read. */
const NUMBER_MEMBERS = [...Object.keys(NUMBER_PREDICATES), 'MAX_SAFE_INTEGER'];

const named = (text: string) => Object.hasOwn(GLOBAL_NUMBERS, text);

// The access of which `node`, an identifier `Number`, is the object, when it names a member that is read.
function memberAccess(node: Identifier): PropertyAccessExpression | undefined {
  const access = node.parent as PropertyAccessExpression;
  return access.kind === SyntaxKind.PropertyAccessExpression && access.expression === node
    && NUMBER_MEMBERS.includes((access.name as Identifier).text) ? access : undefined;
}

/**
 * The positions of the identifiers under `root` that mean a global value of the library, and of each `Number`
 * that means the library's, in front of a member that only the library declares.
 */
export async function libraryGlobals(checker: Checker, isLibrary: IsLibrary, root: Node): Promise<Set<number>> {
  const found: Identifier[] = [];
  const todo: Node[] = [root];
  for (let node = todo.pop(); node; node = todo.pop()) {
    const { text } = node as Identifier;
    if (node.kind === SyntaxKind.Identifier && (named(text) || text === 'Number' && memberAccess(node as Identifier))) {
      found.push(node as Identifier);
    }
    node.forEachChild((child) => { todo.push(child); });
  }
  if (found.length === 0) return new Set();
  const symbols = await checker.getSymbolAtLocation(found);
  const result = new Set<number>();
  for (const [i, node] of found.entries()) {
    if (!await isLibrarySymbol(symbols[i], node.text, isLibrary)) continue;
    if (node.text === 'Number') {
      const member = await checker.getSymbolAtLocation((memberAccess(node)!.name));
      if (!await isLibrarySymbol(member, (memberAccess(node)!.name as Identifier).text, isLibrary)) continue;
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
  const number = await checker.resolveName('Number', SymbolFlags.Value | SymbolFlags.Alias, at);
  if (number && await isLibrarySymbol(number, 'Number', isLibrary)) {
    const type = await checker.getTypeOfSymbol(number);
    for (const name of NUMBER_MEMBERS) {
      if (await isLibrarySymbol(await type?.getProperty(name), name, isLibrary)) found.push(`Number.${name}`);
    }
  }
  return found;
}
