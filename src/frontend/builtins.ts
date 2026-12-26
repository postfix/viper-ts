// The exact built-ins of number (doc/viper-ts-builtins-design.md): which names mean those of the library.
import { SyntaxKind, type Identifier, type Node } from 'typescript/ast';
import { SymbolFlags, type Checker } from 'typescript/async';
import { isLibrarySymbol, type IsLibrary } from './math.ts';

/** By global value property: its value and its rule. Neither can be assigned or redefined at run time. */
export const GLOBAL_NUMBERS: Readonly<Record<string, { value: number; rule: string }>> = {
  NaN: { value: NaN, rule: 'global-nan' },
  Infinity: { value: Infinity, rule: 'global-infinity' },
};

const named = (text: string) => Object.hasOwn(GLOBAL_NUMBERS, text);

/** The positions of the identifiers under `root` that mean a global value of the library. */
export async function libraryGlobals(checker: Checker, isLibrary: IsLibrary, root: Node): Promise<Set<number>> {
  const found: Identifier[] = [];
  const todo: Node[] = [root];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (node.kind === SyntaxKind.Identifier && named((node as Identifier).text)) found.push(node as Identifier);
    node.forEachChild((child) => { todo.push(child); });
  }
  if (found.length === 0) return new Set();
  const symbols = await checker.getSymbolAtLocation(found);
  const result = new Set<number>();
  for (const [i, node] of found.entries()) if (await isLibrarySymbol(symbols[i], node.text, isLibrary)) result.add(node.pos);
  return result;
}

/** The global values that a clause of the function `at` can name: what the compiler reads there is that of the library. */
export async function globalsAt(checker: Checker, isLibrary: IsLibrary, at: Node): Promise<string[]> {
  const found: string[] = [];
  for (const name of Object.keys(GLOBAL_NUMBERS)) {
    const symbol = await checker.resolveName(name, SymbolFlags.Value | SymbolFlags.Alias, at);
    if (await isLibrarySymbol(symbol, name, isLibrary)) found.push(name);
  }
  return found;
}
