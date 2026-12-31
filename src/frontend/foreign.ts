// The places in one file where code runs that no searched file holds: text that is made into code, the parts of
// Node that run text or change how modules are loaded, and a load of a file that was not searched. Such code can
// write every built-in and every module. It counts by what is used, not by what is done with it.
import { SyntaxKind, type BinaryExpression, type Identifier, type Node, type SourceFile } from "typescript/ast";
import { isUnionType, SignatureKind, TypeFlags, type Checker, type Type } from "typescript/async";
import { beyondList, type Accepted } from "./allowed.ts";
import { inEmittedHelper } from "./helpers.ts";
import { due, turn } from "./math.ts";
import { bare, loose, wrapped } from "./reached.ts";

const GLOBALS = new Set(["globalThis", "window", "self", "global"]);
// Members of the global object that give a global object again.
const AGAIN = new Set([...GLOBALS, "frames", "parent", "top"]);
const MAKERS = new Set(["eval", "Function"]);
const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate"]);
const RUNS = /^(node:)?(vm|inspector(\/promises)?)$/;
const LOADER = /^(node:)?module$/;
// What of `node:module` runs and changes nothing; `createRequire` is followed as `require` is.
const HARMLESS = new Set(["createRequire", "builtinModules", "isBuiltin"]);
// A specifier with another ending names no code.
const CODE = /^(\.[cm]?[jt]sx?)?$/;
const COMPARES = new Set([
  SyntaxKind.EqualsEqualsToken, SyntaxKind.EqualsEqualsEqualsToken, SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken, SyntaxKind.InstanceOfKeyword,
]);

const TESTS = new Set([SyntaxKind.IfStatement, SyntaxKind.TypeOfExpression, SyntaxKind.ExpressionStatement]);
// What a name is declared by where it is one of the program's own and not the global object. A variable counts with
// its value only: what gives it the global object is refused where that stands.
const OWN = new Set([SyntaxKind.Parameter, SyntaxKind.BindingElement, SyntaxKind.FunctionDeclaration,
  SyntaxKind.ClassDeclaration, SyntaxKind.ImportSpecifier, SyntaxKind.ImportClause, SyntaxKind.NamespaceImport]);

// Whether the value is only read from, tested or compared where it stands, and so does not get away.
function staysHere(value: Node): boolean {
  const parent = loose(value.parent);
  if (TESTS.has(parent.kind)) return true;
  if (parent.kind === SyntaxKind.ConditionalExpression) return (value.parent as unknown as { condition: Node }).condition === value;
  if (parent.kind === SyntaxKind.PrefixUnaryExpression) {
    return (value.parent as unknown as { operator: SyntaxKind }).operator === SyntaxKind.ExclamationToken;
  }
  if (parent.kind !== SyntaxKind.BinaryExpression) return false;
  const { operatorToken: { kind }, left } = value.parent as BinaryExpression;
  return COMPARES.has(kind) || kind === SyntaxKind.InKeyword || (kind === SyntaxKind.AmpersandAmpersandToken && left === value);
}

const textOf = (node: Node | undefined) => (node && (node.kind === SyntaxKind.StringLiteral
  || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral) ? loose(node).text : undefined);
const nameOf = (node: Node | undefined) => (node as Identifier | undefined)?.text;

// The text that a specifier which is no literal surely begins with.
function beginning(node: Node): string {
  const at = bare(node);
  if (at.kind === SyntaxKind.BinaryExpression) return beginning((at as BinaryExpression).left);
  if (at.kind === SyntaxKind.TemplateExpression) return (at as unknown as { head: { text: string } }).head.text;
  return textOf(at) ?? "";
}

// Whether the type can be that of a text.
async function mayBeText(type: Type): Promise<boolean> {
  if (isUnionType(type)) {
    for (const part of await type.getTypes()) if (await mayBeText(part)) return true;
    return false;
  }
  return !!(type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.StringLike));
}

// `searched` says whether the relative specifier leads to a searched file, or out of the project; `declared`,
// whether a declaration file stands for it.
export async function foreignCode(
  checker: Checker, file: SourceFile, searched: (specifier: string) => boolean, declared: (specifier: string) => boolean,
  accepted: Accepted,
): Promise<Node | undefined> {
  const nodes: Node[] = [];
  const todo: Node[] = [file];
  // One visit of each node, so it is not counted as work of the search: that counts what can grow faster than the
  // files. The event loop still gets its turns.
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (nodes.length % 5_000 === 4_999) await turn();
    nodes.push(node);
    node.forEachChild((child) => { todo.push(child); });
  }
  const loaders = new Set(["require"]);
  for (const node of nodes) {
    if (node.kind !== SyntaxKind.VariableDeclaration) continue;
    const { name, initializer } = loose(node);
    const call = initializer && bare(initializer);
    if (call?.kind === SyntaxKind.CallExpression && nameOf(loose(call).expression) === "createRequire") loaders.add(nameOf(name)!);
  }
  const mayText = async (node: Node) => {
    const type = await checker.getTypeAtLocation(node);
    return !type || mayBeText(type);
  };
  const isGlobal = async (name: Node) => {
    if (!GLOBALS.has(nameOf(name)!)) return false;
    const symbol = await checker.getSymbolAtLocation(name);
    for (const handle of symbol?.declarations ?? []) {
      const declaration = await handle.resolve();
      if (!declaration || !(OWN.has(declaration.kind)
        || (declaration.kind === SyntaxKind.VariableDeclaration && loose(declaration).initializer))) return true;
    }
    return !symbol?.declarations.length;
  };
  // Whether the name stands for the global object and lets it go, from where code can reach `eval` under any name.
  const letsGlobalGo = async (name: Node) => {
    const parent = loose(name.parent);
    // A name that declares or names a member is no value; a shorthand property is one.
    if ((parent.name === name && parent.kind !== SyntaxKind.ShorthandPropertyAssignment)
      || (name.parent as unknown as { propertyName?: Node }).propertyName === name
      || (parent.kind >= SyntaxKind.FirstTypeNode && parent.kind <= SyntaxKind.LastTypeNode)
      || parent.kind === SyntaxKind.QualifiedName || !await isGlobal(name)) return false;
    let value = wrapped(name);
    for (;;) {
      const up = loose(value.parent);
      if ((up.kind !== SyntaxKind.PropertyAccessExpression && up.kind !== SyntaxKind.ElementAccessExpression)
        || up.expression !== value) return !staysHere(value);
      const key = up.kind === SyntaxKind.PropertyAccessExpression ? nameOf(up.name)
        : textOf(bare((value.parent as unknown as { argumentExpression: Node }).argumentExpression));
      if (!AGAIN.has(key!)) return false;
      value = wrapped(value.parent);
    }
  };
  // Whether only these members of `node:module` are taken from the value.
  const onlyHarmless = (value: Node): boolean => {
    const at = wrapped(value);
    const parent = loose(at.parent);
    if (parent.kind === SyntaxKind.PropertyAccessExpression && parent.expression === at) return HARMLESS.has(nameOf(parent.name)!);
    if (parent.kind !== SyntaxKind.VariableDeclaration || parent.name!.kind !== SyntaxKind.ObjectBindingPattern) return false;
    const { elements } = parent.name as unknown as { elements: readonly { dotDotDotToken?: Node; propertyName?: Node; name: Node }[] };
    return elements.every(({ dotDotDotToken, propertyName, name }) => !dotDotDotToken && HARMLESS.has(nameOf(propertyName ?? name)!));
  };
  // Whether a load of `specifier` runs code that the search does not read.
  const loads = (specifier: string) => /^(data|file):/i.test(specifier) || RUNS.test(specifier)
    || (/^(\.\.?(\/|$)|\/)/.test(specifier) && CODE.test(/\.[^./]*$/.exec(specifier.replace(/^.*\//, ""))?.[0] ?? "") && !searched(specifier));

  // In the order of the file.
  nodes.sort((a, b) => a.pos - b.pos);
  const beyond = await beyondList(checker, file, nodes, accepted);
  if (beyond) return beyond;
  for (const node of nodes) {
    if (due()) await turn();
    if (inEmittedHelper(node, file)) continue;
    const parts = loose(node);
    const parent = node.parent && loose(node.parent);
    switch (node.kind) {
      case SyntaxKind.ImportDeclaration:
      case SyntaxKind.ExportDeclaration: {
        const { moduleSpecifier, importClause, isTypeOnly, exportClause } = node as unknown as {
          moduleSpecifier?: Node; isTypeOnly?: boolean; exportClause?: unknown;
          importClause?: { phaseModifier?: SyntaxKind; name?: Node; namedBindings?: { kind: SyntaxKind; elements?: readonly { name: Node; propertyName?: Node; isTypeOnly?: boolean }[] } };
        };
        const specifier = textOf(moduleSpecifier);
        if (specifier === undefined || isTypeOnly || importClause?.phaseModifier === SyntaxKind.TypeKeyword) continue;
        // An `import` that names only types is left out of the JavaScript, and one of a file that is not there
        // fails before the program runs.
        if (loads(specifier) && !declared(specifier)) return node;
        if (!LOADER.test(specifier)) continue;
        const elements = importClause?.namedBindings?.elements
          ?? (exportClause as { elements?: readonly { name: Node; propertyName?: Node; isTypeOnly?: boolean }[] } | undefined)?.elements;
        if (node.kind === SyntaxKind.ImportDeclaration && !importClause) continue;
        if (importClause?.name || !elements
          || !elements.every(({ name, propertyName, isTypeOnly: type }) => type || HARMLESS.has(nameOf(propertyName ?? name)!))) return node;
        continue;
      }
      case SyntaxKind.ImportEqualsDeclaration: {
        const specifier = textOf((node as unknown as { moduleReference: { expression?: Node } }).moduleReference.expression);
        if (specifier !== undefined && (loads(specifier) || LOADER.test(specifier))) return node;
        continue;
      }
      case SyntaxKind.CallExpression:
      case SyntaxKind.NewExpression: {
        const callee = bare(parts.expression!);
        const [first] = parts.arguments ?? [];
        const called = nameOf(callee.kind === SyntaxKind.PropertyAccessExpression ? loose(callee).name : callee);
        const member = callee.kind === SyntaxKind.PropertyAccessExpression ? loose(callee) : undefined;
        if (first && TIMERS.has(called!) && bare(first).kind !== SyntaxKind.ArrowFunction
          && bare(first).kind !== SyntaxKind.FunctionExpression && await mayText(first)) return node;
        const loading = callee.kind === SyntaxKind.ImportKeyword
          || (callee.kind === SyntaxKind.Identifier && loaders.has(called!))
          || (callee.kind === SyntaxKind.CallExpression && nameOf(loose(callee).expression) === "createRequire")
          || (called === "require" && member && ["module", "main", "mainModule"].includes(
            nameOf(member.expression!.kind === SyntaxKind.Identifier ? member.expression : loose(member.expression!).name)!));
        if (!loading || !first) continue;
        const specifier = textOf(bare(first));
        if (specifier === undefined) {
          // A load of a path that nothing shows, which can be a file that the program writes first.
          const start = beginning(first);
          if (start === "" || /^(data:|file:|\/)/i.test(start)) return node;
          continue;
        }
        if (loads(specifier)) return node;
        if (LOADER.test(specifier) && !onlyHarmless(callee.kind === SyntaxKind.ImportKeyword
          && loose(wrapped(node).parent).kind === SyntaxKind.AwaitExpression ? wrapped(node).parent : node)) return node;
        continue;
      }
      case SyntaxKind.PropertyAccessExpression:
      case SyntaxKind.ElementAccessExpression: {
        const of = bare(parts.expression!);
        const key = node.kind === SyntaxKind.PropertyAccessExpression ? nameOf(parts.name)
          : textOf(bare((node as unknown as { argumentExpression: Node }).argumentExpression));
        const on = nameOf(of);
        if (GLOBALS.has(on!) && (of.kind !== SyntaxKind.Identifier || await isGlobal(of))) {
          if (MAKERS.has(key!)) return node;
          // A key that is not known can name `eval`.
          if (key === undefined && await mayText((node as unknown as { argumentExpression: Node }).argumentExpression)) {
            const type = await checker.getTypeAtLocation((node as unknown as { argumentExpression: Node }).argumentExpression);
            if (!type || type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.String)) return node;
          }
        }
        if ((on === "require" && (key === "cache" || key === "extensions")) || (on === "module" && key === "constructor")
          || key === "getBuiltinModule") return node;
        if (key !== "constructor") continue;
        const value = wrapped(node);
        const up = loose(value.parent);
        // Its name, its prototype and a comparison give nothing that runs.
        if ((up.kind === SyntaxKind.PropertyAccessExpression && ["name", "prototype"].includes(nameOf(up.name)!))
          || (up.kind === SyntaxKind.BinaryExpression && COMPARES.has((value.parent as BinaryExpression).operatorToken.kind))) continue;
        const type = await checker.getTypeAtLocation(of);
        const runs = of.kind === SyntaxKind.FunctionExpression || of.kind === SyntaxKind.ArrowFunction
          || (type !== undefined && !(type.flags & (TypeFlags.Any | TypeFlags.Unknown))
            && ((await checker.getSignaturesOfType(type, SignatureKind.Call)).length > 0
              || (await checker.getSignaturesOfType(type, SignatureKind.Construct)).length > 0));
        if (runs) return node;
        // Of an unknown value: a call that gives it a text.
        if ((up.kind === SyntaxKind.CallExpression || up.kind === SyntaxKind.NewExpression) && up.expression === value) {
          const [first] = up.arguments ?? [];
          if (first && await mayText(first)) return node;
        }
        continue;
      }
      case SyntaxKind.Identifier: {
        const text = nameOf(node)!;
        if (GLOBALS.has(text) && await letsGlobalGo(node)) return node;
        if (!MAKERS.has(text)) continue;
        // A member or a key of that name, a type, and what only compares or reads `Function.prototype`, run nothing.
        if (parent!.name === node || (parent!.kind >= SyntaxKind.FirstTypeNode && parent!.kind <= SyntaxKind.LastTypeNode)
          || parent!.kind === SyntaxKind.QualifiedName || parent!.kind === SyntaxKind.TypeOfExpression) continue;
        if (text === "Function") {
          if (parent!.kind === SyntaxKind.BinaryExpression && COMPARES.has((node.parent as BinaryExpression).operatorToken.kind)) continue;
          if (parent!.kind === SyntaxKind.PropertyAccessExpression && nameOf(parent!.name) === "prototype") continue;
          // The compiler writes it as the design type of a method, which its own helper only records.
          if (parent!.kind === SyntaxKind.CallExpression && nameOf(parent!.expression) === "__metadata") continue;
        }
        return node;
      }
    }
  }
  return undefined;
}
