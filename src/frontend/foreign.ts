// The places in one file where code runs that no searched file holds: text that is made into code, the parts of
// Node that run text or change how modules are loaded, and a load of a file that was not searched. Such code can
// write every built-in and every module. It counts by what is used, not by what is done with it.
import { SyntaxKind, type BinaryExpression, type Identifier, type Node, type SourceFile } from "typescript/ast";
import { isUnionType, SignatureKind, TypeFlags, type Checker, type Type } from "typescript/async";
import { inEmittedHelper } from "./helpers.ts";
import { count, due, turn } from "./math.ts";
import { bare, loose, wrapped } from "./reached.ts";

const GLOBALS = new Set(["globalThis", "window", "self", "global"]);
const MAKERS = new Set(["eval", "Function"]);
const TIMERS = new Set(["setTimeout", "setInterval", "setImmediate"]);
const TRIGGERS = /eval|Function|constructor|require|import|from|setTimeout|setInterval|setImmediate|getBuiltinModule|globalThis|window|self|global|module|\\u/;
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
): Promise<Node | undefined> {
  // A file without any of these words has none of what is looked for. An identifier can be spelled with escapes.
  if (!TRIGGERS.test(file.text)) return undefined;
  const nodes: Node[] = [];
  const todo: Node[] = [file];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (due()) await turn();
    count();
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
        if (GLOBALS.has(on!)) {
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
