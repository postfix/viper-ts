// The places in one file where a module object is written or escapes. A module object is what `require`, `import()`,
// `import x =`, a default import or a namespace import gives. Reading a member of it by a literal name is no
// escape. Where it goes anywhere else — to a function, into a member, out of a function, a spread, a key that is
// not a literal — it can be written there, and counts as written.
import {
  SyntaxKind, type BinaryExpression, type CallExpression, type Identifier, type Node, type SourceFile } from "typescript/ast";
import type { Checker } from "typescript/async";
import { helpersOf } from "./helpers.ts";
import { count, due, turn } from "./math.ts";
import { assigns, bare, EITHER, loose, outer, target, wrapped } from "./reached.ts";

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

// What a file may ask of its own `module`: the object itself and everything else on it can lead to the exports
// objects of other files.
const OF_MODULE = new Set(["exports", "id", "filename", "path", "paths", "loaded", "require", "hot"]);

// The one table of the places where a value goes no further and no code runs with it. Every other place counts as
// one that can write the value, so what is not listed here needs no entry of its own: ToPrimitive, ToString,
// ToNumber, ToNumeric (unary `+ - ~`, `++`, `--`, every operator of arithmetic, comparison and `+=`, templates),
// ToPropertyKey (computed names, element keys, the left of `in`), abstract equality, the left of `instanceof`
// (`Symbol.hasInstance` of the right side gets the value), spread, iteration and patterns of a list, calls of
// built-ins such as `String`, `JSON`, `Date`, `Error` and `Array.prototype.join`, `extends`, and `await` (`then`).
// What the table and `comparesOnly` name runs no such code: tests for truth, `typeof`, `void`, `delete`, `switch`
// and `case` and `===` (strict equality), `== null`, and the right of `in` and `instanceof`.
const INERT = new Set([
  SyntaxKind.TypeOfExpression, SyntaxKind.VoidExpression, SyntaxKind.DeleteExpression, SyntaxKind.ExpressionStatement,
  SyntaxKind.IfStatement, SyntaxKind.WhileStatement, SyntaxKind.DoStatement, SyntaxKind.ForStatement,
  SyntaxKind.SwitchStatement, SyntaxKind.CaseClause,
]);
const runsNothing = (value: Node) => INERT.has(value.parent.kind)
  || (value.parent.kind === SyntaxKind.PrefixUnaryExpression && loose(value.parent).operator === SyntaxKind.ExclamationToken);
const LOGICAL_ASSIGN = new Set([SyntaxKind.BarBarEqualsToken, SyntaxKind.AmpersandAmpersandEqualsToken, SyntaxKind.QuestionQuestionEqualsToken]);

// Whether the operator only compares the value: `==` converts it where the other side is not `null` or `undefined`,
// `in` converts it on the left, and `instanceof` gives its left side to the right side's method. What `instanceof`
// calls on its right side could only come from a write that is refused elsewhere.
function comparesOnly({ left, right, operatorToken: { kind } }: BinaryExpression, value: Node): boolean {
  if (kind === SyntaxKind.EqualsEqualsEqualsToken || kind === SyntaxKind.ExclamationEqualsEqualsToken) return true;
  if (kind === SyntaxKind.InKeyword || kind === SyntaxKind.InstanceOfKeyword) return right === value;
  if (kind !== SyntaxKind.EqualsEqualsToken && kind !== SyntaxKind.ExclamationEqualsToken) return false;
  const other = bare(left === value ? right : left);
  return other.kind === SyntaxKind.NullKeyword || (other.kind === SyntaxKind.Identifier && loose(other).text === "undefined");
}

export interface Watched {
  // The names under which a file exports a whole module, so that the member of that name is one.
  namespaces: ReadonlySet<string>;
  // The names that the modules in question export themselves. Only these, read from a module, are known to give
  // what that export is: `default` and `module.exports` are what Node adds, and so may be others.
  exported: ReadonlySet<string>;
  // The names that a call may name on a module object: each is a function of the modules that uses nothing of what
  // it is called on.
  receivers: ReadonlySet<string>;
  // Whether this file is one of the modules in question, so that its own `exports` are what must not change.
  own: boolean;
}

export async function moduleEscapes(checker: Checker, file: SourceFile, { namespaces, exported, receivers, own }: Watched): Promise<ModuleEscape[]> {
  // An identifier can be spelled with escapes.
  if (!/require|import|module|exports|from|arguments|\\u/i.test(file.text) && !(own && /\bthis\b/.test(file.text))) return [];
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

  // A name that the module does not export is not known to give less than the module.
  const unlisted = (name: string) => name !== "default" && !namespaces.has(name) && !exported.has(name);
  // Whether a name of the file stands for what Node gives it, and not for a value of the file.
  const free = async (name: Identifier) => {
    const symbol = await checker.getSymbolAtLocation(name);
    if (!symbol) return true;
    const declarations = await Promise.all(symbol.declarations.map((one) => one.resolve()));
    return declarations.every((one) => !one || one.getSourceFile().isDeclarationFile || one.kind === SyntaxKind.SourceFile
      || loose(one).modifiers?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword)
      || (one.parent?.parent as unknown as { modifiers?: readonly { kind: SyntaxKind }[] } | undefined)?.modifiers?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword));
  };
  const reaches = (node: Node) => { found.push({ node, specifier: undefined, away: true, namespace: true }); };
  // Outside a function, `arguments` is what Node gave to the file: its own exports and `module`.
  const ofFunction = (node: Node) => {
    for (let at = outer(node); at.kind !== SyntaxKind.SourceFile; at = outer(at)) {
      if (at.kind === SyntaxKind.FunctionDeclaration || at.kind === SyntaxKind.FunctionExpression || at.kind === SyntaxKind.MethodDeclaration
        || at.kind === SyntaxKind.Constructor || at.kind === SyntaxKind.GetAccessor || at.kind === SyntaxKind.SetAccessor) return true;
    }
    return false;
  };
  for (const name of names) {
    const { text } = name;
    if (text !== "module" && text !== "mainModule" && text !== "arguments" && !(own && text === "exports")) continue;
    if (due()) await turn();
    count();
    const value = wrapped(name);
    const parent = loose(value.parent);
    if ((parent.kind >= SyntaxKind.FirstTypeNode && parent.kind <= SyntaxKind.LastTypeNode) || parent.kind === SyntaxKind.TypeOfExpression) continue;
    if (text === "arguments") {
      if (!((parent.name === value && parent.kind !== SyntaxKind.ShorthandPropertyAssignment)) && !ofFunction(name)) reaches(value);
      continue;
    }
    if (text === "mainModule") {
      // `process.mainModule`: the module that Node started, with all that it loaded. Its `require` is followed above.
      if (parent.kind !== SyntaxKind.PropertyAccessExpression || parent.name !== value) continue;
      const up = loose(wrapped(value.parent).parent);
      if (up.kind === SyntaxKind.BinaryExpression && !assigns((wrapped(value.parent).parent as BinaryExpression).operatorToken.kind)) continue;
      if (up.kind === SyntaxKind.PropertyAccessExpression && (up.name as Identifier).text === "require") continue;
      reaches(value.parent);
      continue;
    }
    // A name of a declaration or of a member is no value.
    if ((parent.name === value && parent.kind !== SyntaxKind.ShorthandPropertyAssignment)
      || (value.parent as unknown as { propertyName?: Node }).propertyName === value || !await free(name)) continue;
    // `require.main === module` compares.
    if (parent.kind === SyntaxKind.BinaryExpression && !assigns((value.parent as BinaryExpression).operatorToken.kind)) continue;
    if (text === "module" && parent.expression === value && (parent.kind === SyntaxKind.PropertyAccessExpression
      || parent.kind === SyntaxKind.ElementAccessExpression)) {
      const member = parent.kind === SyntaxKind.PropertyAccessExpression ? (parent.name as Identifier).text
        : textOf(bare((value.parent as unknown as { argumentExpression: Node }).argumentExpression));
      if (member !== undefined && OF_MODULE.has(member) && !(own && member === "exports")) continue;
    }
    reaches(value);
  }

  // `this` can be the exports object: at the top of a CommonJS file, and in a function that is called as a member
  // of it. A member of a class or of an object is called on that one, as long as nobody takes it off.
  // At the top of a CommonJS file `this` is its exports object. A function gets that object as `this` only where it is
  // called on it, and the calls on a module are judged by what they call.
  if (own) {
    for (const node of nodes) {
      if (node.kind !== SyntaxKind.ThisKeyword) continue;
      if (due()) await turn();
      count();
      let at: Node = outer(node);
      while (at.kind !== SyntaxKind.SourceFile && at.kind !== SyntaxKind.FunctionDeclaration && at.kind !== SyntaxKind.FunctionExpression
        && at.kind !== SyntaxKind.MethodDeclaration && at.kind !== SyntaxKind.Constructor && at.kind !== SyntaxKind.GetAccessor
        && at.kind !== SyntaxKind.SetAccessor && at.kind !== SyntaxKind.PropertyDeclaration
        && at.kind !== SyntaxKind.ClassStaticBlockDeclaration) at = outer(at);
      if (at.kind === SyntaxKind.SourceFile) reaches(node);
    }
  }

  for (const node of nodes) {
    if (due()) await turn();
    count();
    if (node.kind === SyntaxKind.ExportDeclaration) {
      // `export { x } from`: a name that the module does not export hands out what Node gives under it.
      const { moduleSpecifier, exportClause, isTypeOnly } = node as unknown as {
        moduleSpecifier?: Node; isTypeOnly?: boolean;
        exportClause?: { elements?: readonly { name: Node; propertyName?: Node; isTypeOnly?: boolean }[] };
      };
      if (!moduleSpecifier || isTypeOnly) continue;
      for (const element of exportClause?.elements ?? []) {
        if (!element.isTypeOnly && unlisted(loose(element.propertyName ?? element.name).text!)) {
          found.push({ node: element.name, specifier: textOf(moduleSpecifier), away: true, namespace: true });
        }
      }
    } else if (node.kind === SyntaxKind.CallExpression && (node as CallExpression).expression.kind === SyntaxKind.ImportKeyword) {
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
        else if (unlisted(imported)) found.push({ node: element.name, specifier, away: true, namespace: true });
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
          // A call would give the module to a function that nothing names.
          if (!runsNothing(read)) escapes();
          else if (up.kind === SyntaxKind.DeleteExpression || up.kind === SyntaxKind.PrefixUnaryExpression
            || up.kind === SyntaxKind.PostfixUnaryExpression) escapes();
          continue;
        }
      }
      // The default of a module is what the module is, seen from another module format.
      const read = parent.kind === SyntaxKind.PropertyAccessExpression ? parent.name
        : bare((at.parent as unknown as { argumentExpression: Node }).argumentExpression);
      const member_ = loose(read!).text;
      // The module is what such a call is made on: the function gets it as `this`.
      const used = wrapped(at.parent);
      const by = loose(used.parent);
      if (((by.kind === SyntaxKind.CallExpression && by.expression === used)
        || (by.kind === SyntaxKind.TaggedTemplateExpression && (used.parent as unknown as { tag: Node }).tag === used))
        && !(member_ !== undefined && receivers.has(member_))) escapes();
      if (member_ === "default" || (member_ !== undefined && namespaces.has(member_))) values.push({ node: at.parent, specifier, ...kind });
      else if (member_ !== undefined && unlisted(member_)) {
        // A namespace object of an ES module has no other names. The default of a module is judged as a default.
        found.push({ node: at.parent, specifier, away: true, ...(byDefault ? { byDefault } : { namespace: true }) });
      }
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
              if (taken !== "default" && !namespaces.has(taken)) {
                if (unlisted(taken)) found.push({ node: element.name, specifier, away: true, ...(byDefault ? { byDefault } : { namespace: true }) });
                continue;
              }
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
        // `await` calls `then`, also the one of a shared prototype, with the module as `this`.
        escapes();
        values.push({ node: at.parent, specifier, ...kind });
        continue;
      case SyntaxKind.BinaryExpression: {
        const { left, right, operatorToken: { kind: operator } } = at.parent as BinaryExpression;
        if (assigns(operator)) {
          // A variable that had the module is given another value. `+=` and its kind convert what it holds.
          if (at === right || (operator !== SyntaxKind.EqualsToken && !LOGICAL_ASSIGN.has(operator))) escapes();
        } else if (EITHER.has(operator)) values.push({ node: at.parent, specifier, ...kind });
        else if (!comparesOnly(at.parent as BinaryExpression, at)) escapes();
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
        if (!runsNothing(at)) escapes();
    }
  }
  // In the order of the file.
  return found.sort((a, b) => a.node.pos - b.node.pos);
}
