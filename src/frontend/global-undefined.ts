// The value `undefined` is the global of that name. A file can declare or import the name for another value
// (`const undefined = null` in a module), so the compiler's symbol decides, never the text.
import { SyntaxKind, type Identifier, type Node } from 'typescript/ast';
import { SymbolFlags, type Checker, type Symbol } from 'typescript/async';

/** The global `undefined` is the one symbol of that name that no source declares. */
export const isGlobalUndefined = (symbol: Symbol | undefined): boolean =>
  symbol?.name === 'undefined' && symbol.declarations.length === 0;

/** The positions of the identifiers `undefined` under `root` that are not the global one. */
export async function otherUndefineds(checker: Checker, root: Node): Promise<Set<number>> {
  const found: Identifier[] = [];
  const todo: Node[] = [root];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (node.kind === SyntaxKind.Identifier && (node as Identifier).text === 'undefined') found.push(node as Identifier);
    node.forEachChild((child) => { todo.push(child); });
  }
  if (found.length === 0) return new Set();
  const symbols = await checker.getSymbolAtLocation(found);
  return new Set(found.filter((_, i) => !isGlobalUndefined(symbols[i])).map(({ pos }) => pos));
}

/** Whether `undefined` in a clause of the function `at` would be read as another value by the compiler. */
export const undefinedIsHidden = async (checker: Checker, at: Node): Promise<boolean> =>
  !isGlobalUndefined(await checker.resolveName('undefined', SymbolFlags.Value | SymbolFlags.Alias, at));
