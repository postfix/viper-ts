// The places in one file where a module object is written or escapes. A module object is what `require`, `import()`,
// `import x =`, a default import or a namespace import gives. Reading a member of it by a literal name is no
// escape. Where it goes anywhere else — to a function, into a member, out of a function, a spread, a key that is
// not a literal — it can be written there, and counts as written.
import {
  SyntaxKind, type BinaryExpression, type CallExpression, type Identifier, type Node, type SourceFile,
} from "typescript/ast";
import type { Checker } from "typescript/async";
import { helpersOf } from "./helpers.ts";
import { count, due, turn } from "./math.ts";
import { assigns, bare, CONSUMING, EITHER, loose, target, wrapped } from "./reached.ts";

export interface ModuleEscape {
  node: Node;
  specifier: string | undefined;
  // The module goes somewhere, or a member of the module object itself is written: a namespace object of an ES
  // module takes neither.
  away?: boolean;
  // It is a namespace object, which `import * as` or `import()` gives.
  namespace?: boolean;
  // It is what a default import gives.
  byDefault?: boolean;
}

const WRITING = new Set(["assign", "defineProperty", "defineProperties", "set", "deleteProperty", "setPrototypeOf"]);
// The helpers that give the module that they are given, as an object of its own with the same members.
const SAME_MODULE = new Set(["__importStar", "__importDefault"]);

const literal = (node: Node | undefined) => node !== undefined
  && (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral);
const textOf = (node: Node | undefined) => (literal(node) ? loose(node!).text : undefined);

// `namespaces`: the names under which a file exports a whole module, so that the member of that name is one.
export async function moduleEscapes(checker: Checker, file: SourceFile, namespaces: ReadonlySet<string>): Promise<ModuleEscape[]> {
  // An identifier can be spelled with escapes.
  if (!/require|import|\\u/i.test(file.text)) return [];
  const nodes: Node[] = [];
  const todo: Node[] = [file];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (due()) await turn();
    count();
    nodes.push(node);
    node.forEachChild((child) => { todo.push(child); });
  }
  const names = nodes.filter((node): node is Identifier => node.kind === SyntaxKind.Identifier);
  const symbols = await checker.getSymbolAtLocation(names);
  const symbolOf = new Map<Node, number>(names.flatMap((name, i) => (symbols[i] ? [[name, symbols[i]!.id] as const] : [])));
  const bySymbol = new Map<number, Identifier[]>();
  const byText = new Map<string, Identifier[]>();
  for (const name of names) {
    const id = symbolOf.get(name);
    if (id !== undefined) (bySymbol.get(id) ?? bySymbol.set(id, []).get(id)!).push(name);
    // `{ m }` and `export { m }` name the variable without having its symbol.
    const { kind } = name.parent;
    if (kind === SyntaxKind.ShorthandPropertyAssignment || (kind === SyntaxKind.ExportSpecifier
      && !(name.parent.parent.parent as unknown as { moduleSpecifier?: Node }).moduleSpecifier)) {
      (byText.get(name.text) ?? byText.set(name.text, []).get(name.text)!).push(name);
    }
  }
  const usesOf = (name: Node) => {
    const id = symbolOf.get(name);
    return [...(id === undefined ? [] : bySymbol.get(id)!.filter((use) => use !== name)),
      ...byText.get((name as Identifier).text) ?? []];
  };
  const helpers = helpersOf(file);

  const found: ModuleEscape[] = [];
  // Module values that are still to be followed.
  type Kind = Pick<ModuleEscape, "namespace" | "byDefault">;
  const values: ({ node: Node; specifier: string | undefined } & Kind)[] = [];
  const followed = new Set<number>();
  const hold = (name: Node, specifier: string | undefined, kind: Kind = {}) => {
    const id = symbolOf.get(name);
    if (id !== undefined) {
      if (followed.has(id)) return;
      followed.add(id);
    }
    for (const use of usesOf(name)) values.push({ node: use, specifier, ...kind });
  };

  // Names that load modules: `require`, and what `createRequire` gives.
  const loaders: { name: Node; made: boolean }[] = names.filter((name) => name.text === "require" || name.text === "createRequire")
    .map((name) => ({ name, made: name.text === "createRequire" }));
  const seenLoaders = new Set<number>();
  for (let loader = loaders.pop(); loader; loader = loaders.pop()) {
    if (due()) await turn();
    count();
    const { made } = loader;
    const value = wrapped(loader.name);
    const parent = loose(value.parent);
    if (parent.kind === SyntaxKind.PropertyAccessExpression && parent.name === value) {
      // `module.require`, `require.main.require`: another name of the loader. `schema.require()` is none.
      const on = loose(parent.expression!);
      const of = on.kind === SyntaxKind.Identifier ? on.text : (on.name as Identifier | undefined)?.text;
      if (made || of === "module" || of === "main" || of === "mainModule") found.push({ node: value.parent, specifier: undefined });
      continue;
    }
    // Declarations, imports of `createRequire` and keys of objects name no value.
    if ((parent.kind === SyntaxKind.VariableDeclaration && parent.name === value) || parent.kind === SyntaxKind.ImportSpecifier
      || parent.kind === SyntaxKind.BindingElement || parent.kind === SyntaxKind.Parameter
      || ((parent.kind === SyntaxKind.PropertyAssignment || parent.kind === SyntaxKind.PropertySignature
        || parent.kind === SyntaxKind.PropertyDeclaration || parent.kind === SyntaxKind.MethodDeclaration
        || parent.kind === SyntaxKind.MethodSignature) && parent.name === value)) continue;
    if (parent.kind === SyntaxKind.TypeOfExpression || (parent.kind >= SyntaxKind.FirstTypeNode && parent.kind <= SyntaxKind.LastTypeNode)) continue;
    if (parent.kind === SyntaxKind.CallExpression && parent.expression === value) {
      if (!made) {
        const [first] = parent.arguments!;
        values.push({ node: value.parent, specifier: textOf(first) });
        continue;
      }
      // `const load = createRequire(import.meta.url)`: the name is followed as `require` is.
      const call = wrapped(value.parent);
      const holder = loose(call.parent);
      if (holder.kind === SyntaxKind.VariableDeclaration && holder.initializer === call && holder.name!.kind === SyntaxKind.Identifier) {
        const id = symbolOf.get(holder.name!);
        if (id !== undefined && !seenLoaders.has(id)) {
          seenLoaders.add(id);
          for (const use of usesOf(holder.name!)) loaders.push({ name: use, made: false });
        }
      } else if (holder.kind === SyntaxKind.CallExpression && holder.expression === call) {
        values.push({ node: call.parent, specifier: textOf(holder.arguments![0]) });
      } else found.push({ node: value.parent, specifier: undefined });
      continue;
    }
    if (parent.kind === SyntaxKind.PropertyAccessExpression && parent.expression === value) {
      const member = (parent.name as Identifier).text;
      // `require.resolve(x)` gives a path, and `require.main === module` compares.
      if (member === "resolve") continue;
      if (member === "main" && loose(wrapped(value.parent).parent).kind === SyntaxKind.BinaryExpression) continue;
    }
    found.push({ node: value, specifier: undefined });
  }

  for (const node of nodes) {
    if (due()) await turn();
    count();
    if (node.kind === SyntaxKind.CallExpression && (node as CallExpression).expression.kind === SyntaxKind.ImportKeyword) {
      // A promise of the module: only `await` gives the module to what can be followed.
      const call = wrapped(node);
      const parent = loose(call.parent);
      const specifier = textOf((node as CallExpression).arguments[0]);
      if (parent.kind === SyntaxKind.AwaitExpression) values.push({ node: call.parent, specifier, namespace: true });
      else if (parent.kind !== SyntaxKind.ExpressionStatement && parent.kind !== SyntaxKind.VoidExpression) {
        found.push({ node, specifier, away: true, namespace: true });
      }
    } else if (node.kind === SyntaxKind.ImportEqualsDeclaration) {
      const { name, moduleReference } = node as unknown as { name: Node; moduleReference: { expression?: Node } };
      if (moduleReference.expression) {
        if ((node as unknown as { modifiers?: readonly { kind: SyntaxKind }[] }).modifiers
          ?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)) found.push({ node, specifier: textOf(moduleReference.expression) });
        hold(name, textOf(moduleReference.expression), { namespace: true });
      }
    } else if (node.kind === SyntaxKind.ImportDeclaration) {
      const { moduleSpecifier, importClause } = node as unknown as {
        moduleSpecifier: Node;
        importClause?: { phaseModifier?: SyntaxKind; name?: Node; namedBindings?: { kind: SyntaxKind; name?: Node; elements?: readonly { name: Node; propertyName?: Node; isTypeOnly?: boolean }[] } };
      };
      if (!importClause || importClause.phaseModifier === SyntaxKind.TypeKeyword) continue;
      const specifier = textOf(moduleSpecifier);
      const { name, namedBindings } = importClause;
      if (name) hold(name, specifier, { byDefault: true });
      if (namedBindings?.kind === SyntaxKind.NamespaceImport) hold(namedBindings.name!, specifier, { namespace: true });
      for (const element of namedBindings?.elements ?? []) {
        const imported = ((element.propertyName ?? element.name) as Identifier).text;
        if (element.isTypeOnly) continue;
        if (imported === "default") hold(element.name, specifier, { byDefault: true });
        else if (namespaces.has(imported)) hold(element.name, specifier, { namespace: true });
      }
    }
  }

  for (let value = values.pop(); value; value = values.pop()) {
    if (due()) await turn();
    count();
    const { specifier, namespace, byDefault } = value;
    const kind: Kind = { ...(namespace && { namespace }), ...(byDefault && { byDefault }) };
    const at = wrapped(value.node);
    const parent = loose(at.parent);
    const escapes = () => { found.push({ node: at.parent, specifier, away: true, ...kind }); };
    // A type names no value.
    if ((parent.kind >= SyntaxKind.FirstTypeNode && parent.kind <= SyntaxKind.LastTypeNode) || parent.kind === SyntaxKind.QualifiedName) continue;
    if ((parent.kind === SyntaxKind.PropertyAccessExpression || parent.kind === SyntaxKind.ElementAccessExpression)
      && parent.expression === at) {
      if (parent.kind === SyntaxKind.ElementAccessExpression) {
        const key = bare((at.parent as unknown as { argumentExpression: Node }).argumentExpression);
        if (!literal(key) && key.kind !== SyntaxKind.NumericLiteral) {
          // Which member is read is not known. One that is only called or computed with goes nowhere.
          const read = wrapped(at.parent);
          const up = loose(read.parent);
          if (!(up.kind === SyntaxKind.CallExpression && up.expression === read) && !CONSUMING.has(up.kind)) escapes();
          else if (up.kind === SyntaxKind.DeleteExpression || up.kind === SyntaxKind.PrefixUnaryExpression
            || up.kind === SyntaxKind.PostfixUnaryExpression) escapes();
          continue;
        }
      }
      // The default of a module is what the module is, seen from another module format.
      const read = parent.kind === SyntaxKind.PropertyAccessExpression ? parent.name
        : bare((at.parent as unknown as { argumentExpression: Node }).argumentExpression);
      const member_ = loose(read!).text;
      if (member_ === "default" || (member_ !== undefined && namespaces.has(member_))) values.push({ node: at.parent, specifier, ...kind });
      // A write of a member, also of a member of a member.
      let member = wrapped(at.parent);
      for (;;) {
        const up = loose(member.parent);
        const { operator } = up;
        const given = up.kind === SyntaxKind.CallExpression && up.arguments![0] === member
          && loose(up.expression!).kind === SyntaxKind.PropertyAccessExpression
          && WRITING.has((loose(up.expression!).name as Identifier).text);
        if (target(member) || given || up.kind === SyntaxKind.DeleteExpression
          || (operator === SyntaxKind.PlusPlusToken || operator === SyntaxKind.MinusMinusToken)) {
          found.push({ node: member.parent, specifier, ...kind, ...(member === wrapped(at.parent) && { away: true }) });
          break;
        }
        if ((up.kind !== SyntaxKind.PropertyAccessExpression && up.kind !== SyntaxKind.ElementAccessExpression)
          || up.expression !== member) break;
        member = wrapped(member.parent);
      }
      continue;
    }
    switch (parent.kind) {
      case SyntaxKind.VariableDeclaration: {
        if (parent.initializer !== at) continue;
        const statement = loose(at.parent.parent.parent);
        if (statement.modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)) { escapes(); continue; }
        const name = parent.name!;
        if (name.kind === SyntaxKind.Identifier) hold(name, specifier, kind);
        else {
          // A pattern that takes members by their names.
          const { elements } = name as unknown as { elements: readonly { dotDotDotToken?: Node; propertyName?: Node; name: Node }[] };
          if (name.kind !== SyntaxKind.ObjectBindingPattern || elements.some(({ dotDotDotToken, propertyName }) =>
            dotDotDotToken || propertyName?.kind === SyntaxKind.ComputedPropertyName)) escapes();
          else {
            for (const element of elements) {
              const taken = loose(element.propertyName ?? element.name).text!;
              if (taken !== "default" && !namespaces.has(taken)) continue;
              if (element.name.kind === SyntaxKind.Identifier) hold(element.name, specifier, kind);
              else escapes();
            }
          }
        }
        continue;
      }
      // The declaration of the name itself.
      case SyntaxKind.ImportClause:
      case SyntaxKind.NamespaceImport:
      case SyntaxKind.ImportSpecifier:
      case SyntaxKind.ImportEqualsDeclaration:
        continue;
      case SyntaxKind.AwaitExpression:
        values.push({ node: at.parent, specifier, ...kind });
        continue;
      case SyntaxKind.BinaryExpression: {
        const { left, right, operatorToken: { kind: operator } } = at.parent as BinaryExpression;
        if (assigns(operator)) {
          // A variable that had the module is given another value.
          if (at === right) escapes();
        } else if (EITHER.has(operator)) values.push({ node: at.parent, specifier, ...kind });
        continue;
      }
      case SyntaxKind.ConditionalExpression:
        if (parent.condition !== at) values.push({ node: at.parent, specifier, ...kind });
        continue;
      case SyntaxKind.ForInStatement:
        continue;
      case SyntaxKind.CallExpression:
      case SyntaxKind.NewExpression: {
        const callee = parent.expression!;
        if (callee === at) continue;
        // The compiler's own helpers, with their exact text.
        const called = callee.kind === SyntaxKind.Identifier ? loose(callee).text! : undefined;
        if (called !== undefined && helpers.has(called)) {
          if (SAME_MODULE.has(called)) values.push({ node: at.parent, specifier, ...kind });
          if (SAME_MODULE.has(called) || called === "__exportStar") continue;
        }
        escapes();
        continue;
      }
      default:
        if (!CONSUMING.has(parent.kind)) escapes();
    }
  }
  // In the order of the file.
  return found.sort((a, b) => a.node.pos - b.node.pos);
}
