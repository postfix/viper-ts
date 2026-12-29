// The parameters that a call in a searched file gives a value of which one can see that it need not have the
// declared type: a cast, `any`, `unknown`, or a text that can be a key which leads to a constructor.
import { SyntaxKind, type Node, type SourceFile } from "typescript/ast";
import type { Project } from "typescript/async";
import { count, due, turn } from "./math.ts";
import { harmlessKey, isCast, loose } from "./reached.ts";

const place = (run: Node, index: number | "*") => `${run.getSourceFile().fileName}:${run.pos}:${index}`;

export async function liedParameters(
  sources: Iterable<{ own: Project; source: SourceFile | undefined }>,
): Promise<(parameter: Node) => boolean> {
  const found = new Set<string>();
  for (const { own, source } of sources) {
    if (!source || source.isDeclarationFile) continue;
    const { checker } = own;
    const calls: Node[] = [];
    const todo: Node[] = [source];
    for (let node = todo.pop(); node; node = todo.pop()) {
      if (due()) await turn();
      count();
      if ((node.kind === SyntaxKind.CallExpression || node.kind === SyntaxKind.NewExpression) && loose(node).arguments?.length) calls.push(node);
      node.forEachChild((child) => { todo.push(child); });
    }
    const given = calls.flatMap((call) => [...loose(call).arguments!]);
    const spread = (node: Node) => (node.kind === SyntaxKind.SpreadElement ? loose(node).expression! : node);
    const types = given.length > 0 ? await checker.getTypeAtLocation(given.map(spread)) : [];
    let next = 0;
    for (const call of calls) {
      const lies: (number | "*")[] = [];
      for (const [index, argument] of loose(call).arguments!.entries()) {
        const type = types[next++];
        const spreads = argument.kind === SyntaxKind.SpreadElement;
        // A function is no key.
        if (argument.kind === SyntaxKind.ArrowFunction || argument.kind === SyntaxKind.FunctionExpression) continue;
        if (isCast(spread(argument)) || !type || !await harmlessKey(type)) lies.push(spreads ? "*" : index);
      }
      if (lies.length === 0) continue;
      // What is called: the signature that the compiler takes, and what the name of the callee stands for.
      const runs: Node[] = [];
      const signature = await checker.getResolvedSignature(call);
      const declared = await signature?.declaration?.resolve();
      if (declared) runs.push(declared);
      let callee = loose(call).expression!;
      if (callee.kind === SyntaxKind.PropertyAccessExpression) callee = loose(callee).name!;
      let symbol = await checker.getSymbolAtLocation(callee);
      if (symbol && symbol.declarations.length > 0) {
        const first = await symbol.declarations[0]!.resolve();
        if (first && (first.kind === SyntaxKind.ImportClause || first.kind === SyntaxKind.ImportSpecifier
          || first.kind === SyntaxKind.ExportSpecifier)) symbol = await checker.getAliasedSymbol(symbol);
        for (const handle of symbol.declarations) {
          const declaration = await handle.resolve();
          if (!declaration) continue;
          const value = loose(declaration).initializer;
          runs.push(declaration, ...(value ? [value] : []));
        }
      }
      for (const run of runs) for (const index of lies) found.add(place(run, index));
    }
  }
  return (parameter) => {
    const run = parameter.parent;
    const index = (run as unknown as { parameters: readonly Node[] }).parameters.indexOf(parameter);
    // An overload has its own declaration: every function of that name beside this one counts.
    const { name } = loose(run);
    const beside: Node[] = [run];
    if (name) {
      run.parent.forEachChild((other) => {
        if (other !== run && other.kind === run.kind && (loose(other).name as { text?: string } | undefined)?.text === (name as unknown as { text?: string }).text) beside.push(other);
      });
    }
    return beside.some((one) => found.has(place(one, index)) || found.has(place(one, "*")));
  };
}
