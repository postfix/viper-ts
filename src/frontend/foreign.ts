// The places in one file where code runs that no searched file holds: text that is made into code, the parts of
// Node that run text or change how modules are loaded, and a load of a file that was not searched. Such code can
// write every built-in and every module. It counts by what is used, not by what is done with it.
import { SyntaxKind, type BinaryExpression, type Identifier, type Node, type SourceFile } from "typescript/ast";
import { isUnionType, SignatureKind, TypeFlags, type Checker, type Type } from "typescript/async";
import { beyondList, type Accepted } from "./allowed.ts";
import { handedAsDesignType, inEmittedHelper } from "./helpers.ts";
import { due, turn, written } from "./math.ts";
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
// The module of Node's timers, which hands out the same ones.
const OF_TIMERS = /^(node:)?timers(\/promises)?$/;
const COMPARES = new Set([
  SyntaxKind.EqualsEqualsToken, SyntaxKind.EqualsEqualsEqualsToken, SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken, SyntaxKind.InstanceOfKeyword,
]);

// What loads and runs code: `require`, the module object, which has one, and what makes another.
// A timer is one too: a browser runs a text that it is given.
type Loader = "require" | "module" | "createRequire" | "setTimeout" | "setInterval" | "setImmediate";
// The members of each that give no way to load anything else, or are followed themselves.
const FOLLOWED = new Map<Loader, ReadonlySet<string>>([
  ["require", new Set(["resolve", "main", "cache", "extensions"])],
  ["module", new Set(["exports", "id", "filename", "path", "paths", "loaded", "require", "parent", "children"])],
]);
// What has `arguments` of its own.
const WITH_ARGUMENTS = new Set([SyntaxKind.FunctionDeclaration, SyntaxKind.FunctionExpression, SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor, SyntaxKind.GetAccessor, SyntaxKind.SetAccessor]);
// Whether the name stands outside every function, where the `arguments` of a CommonJS file are those of the
// function around it, with `require` and `module` among them.
function outsideFunctions(node: Node): boolean {
  for (let at = node.parent; at.kind !== SyntaxKind.SourceFile; at = at.parent) if (WITH_ARGUMENTS.has(at.kind)) return false;
  return true;
}
// The members that can give a loader again; no other one is looked into, so that a long chain costs one look.
const LOADING_MEMBERS = new Set(["main", "mainModule", "require", "parent", "children"]);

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
  // The names under which `createRequire` is taken from `node:module`.
  const makers = new Set(["createRequire"]);
  for (const node of nodes) {
    if (node.kind !== SyntaxKind.ImportSpecifier && node.kind !== SyntaxKind.BindingElement) continue;
    const { propertyName, name } = node as unknown as { propertyName?: Node; name: Node };
    if (nameOf(propertyName) === "createRequire" && nameOf(name) !== undefined) makers.add(nameOf(name)!);
  }
  const loaders = new Set(["require"]);
  // Whether the program itself makes a `require` of that name.
  let madeRequire = false;
  for (const node of nodes) {
    if (node.kind !== SyntaxKind.VariableDeclaration) continue;
    const { name, initializer } = loose(node);
    const call = initializer && bare(initializer);
    if (call?.kind !== SyntaxKind.CallExpression) continue;
    const made = bare(loose(call).expression!);
    if (!makers.has(nameOf(made.kind === SyntaxKind.PropertyAccessExpression ? loose(made).name : made)!)) continue;
    loaders.add(nameOf(name)!);
    madeRequire ||= nameOf(name) === "require";
  }
  const mayText = async (node: Node) => {
    const type = await checker.getTypeAtLocation(node);
    return !type || mayBeText(type);
  };
  // Whether the name is one of the run and not one of the program's own.
  const ofRun = async (name: Node) => {
    const symbol = await checker.getSymbolAtLocation(name);
    for (const handle of symbol?.declarations ?? []) {
      const declaration = await handle.resolve();
      // A function without a body and a class with `declare` write no JavaScript.
      const ambient = (declaration?.kind === SyntaxKind.FunctionDeclaration && !(declaration as unknown as { body?: Node }).body)
        || (declaration?.kind === SyntaxKind.ClassDeclaration
          && [...(declaration as unknown as { modifiers?: Iterable<Node> }).modifiers ?? []].some(({ kind }) => kind === SyntaxKind.DeclareKeyword));
      if (!declaration || ambient || !(OWN.has(declaration.kind)
        || (declaration.kind === SyntaxKind.VariableDeclaration && loose(declaration).initializer))) return true;
    }
    return !symbol?.declarations.length;
  };
  const isGlobal = async (name: Node) => GLOBALS.has(nameOf(name)!) && ofRun(name);
  const keyOf = (node: Node) => node.kind === SyntaxKind.PropertyAccessExpression ? nameOf(loose(node).name)
    : textOf(bare((node as unknown as { argumentExpression: Node }).argumentExpression));
  // What loader the expression gives.
  const loader = async (node: Node): Promise<Loader | undefined> => {
    switch (node.kind) {
      case SyntaxKind.Identifier: {
        const name = nameOf(node)!;
        if (name !== "module" && name !== "arguments" && !loaders.has(name) && !makers.has(name) && !TIMERS.has(name)) return undefined;
        const parent = loose(node.parent);
        // A name that declares or names a member is no value; a shorthand property is one.
        if ((parent.name === node && parent.kind !== SyntaxKind.ShorthandPropertyAssignment)
          || (node.parent as unknown as { propertyName?: Node }).propertyName === node
          || parent.kind === SyntaxKind.ImportSpecifier || parent.kind === SyntaxKind.QualifiedName
          || (parent.kind >= SyntaxKind.FirstTypeNode && parent.kind <= SyntaxKind.LastTypeNode)) return undefined;
        if (makers.has(name)) return "createRequire";
        if (name === "arguments") return outsideFunctions(node) ? "require" : undefined;
        if (name === "module") return await ofRun(node) ? "module" : undefined;
        if (TIMERS.has(name) && !loaders.has(name)) return await ofRun(node) ? name as Loader : undefined;
        return name !== "require" || madeRequire || await ofRun(node) ? "require" : undefined;
      }
      case SyntaxKind.PropertyAccessExpression:
      case SyntaxKind.ElementAccessExpression: {
        const key = keyOf(node);
        if (key === "createRequire") return "createRequire";
        // `window.setTimeout`: a member of the global object.
        if (TIMERS.has(key!)) {
          const of = bare(loose(node).expression!);
          const on = of.kind === SyntaxKind.PropertyAccessExpression ? nameOf(loose(of).name) : nameOf(of);
          return GLOBALS.has(on!) && (of.kind !== SyntaxKind.Identifier || await isGlobal(of)) ? key as Loader : undefined;
        }
        if (!LOADING_MEMBERS.has(key!)) return undefined;
        const of = bare(loose(node).expression!);
        if (key === "mainModule") return nameOf(of) === "process" ? "module" : undefined;
        const on = await loader(of);
        if (key === "main") return on === "require" ? "module" : undefined;
        if (on !== "module") return undefined;
        return key === "require" ? "require" : "module";
      }
      case SyntaxKind.CallExpression:
        return await loader(bare(loose(node).expression!)) === "createRequire" ? "require" : undefined;
      default:
        return undefined;
    }
  };
  // Whether the loader is used where it stands, so that no other code gets it.
  const usedHere = (node: Node, kind: Loader): boolean => {
    const value = wrapped(node);
    const parent = loose(value.parent);
    if (staysHere(value)) return true;
    if ((parent.kind === SyntaxKind.CallExpression || parent.kind === SyntaxKind.NewExpression) && parent.expression === value) return true;
    if ((parent.kind === SyntaxKind.PropertyAccessExpression || parent.kind === SyntaxKind.ElementAccessExpression)
      && parent.expression === value) return !!FOLLOWED.get(kind)?.has(keyOf(value.parent)!);
    // The `require` that the program makes and names, which is followed by that name.
    return node.kind === SyntaxKind.CallExpression && parent.kind === SyntaxKind.VariableDeclaration
      && nameOf(parent.name) !== undefined;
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
  // Whether the value is written as a function. A declared type can lie, so no type is asked.
  const writtenFunction = async (value: Node): Promise<boolean> => {
    const at = bare(value);
    if (at.kind === SyntaxKind.ArrowFunction || at.kind === SyntaxKind.FunctionExpression) return true;
    if (at.kind !== SyntaxKind.Identifier) return false;
    const symbol = await checker.getSymbolAtLocation(at);
    for (const handle of symbol?.declarations ?? []) {
      const declaration = await handle.resolve() as (Node & { body?: Node }) | undefined;
      // In a script, a function at the top is a member of the global object, which a key can write.
      if (declaration?.kind !== SyntaxKind.FunctionDeclaration || !declaration.body || handle.path !== file.path
        || (declaration.parent.kind === SyntaxKind.SourceFile && !file.externalModuleIndicator)) return false;
    }
    return !!symbol?.declarations.length && !nodes.some((other) => other.kind === SyntaxKind.Identifier && nameOf(other) === nameOf(at)
      // A `var` of the name writes it too.
      && (written(other) || (other.parent.kind === SyntaxKind.VariableDeclaration && loose(other.parent).name === other) || (other.parent.kind === SyntaxKind.ShorthandPropertyAssignment && written(other.parent.parent))));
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
    const given = await loader(node);
    if (given && !usedHere(node, given)) accepted.place(node, given);
    switch (node.kind) {
      case SyntaxKind.ImportDeclaration:
      case SyntaxKind.ExportDeclaration: {
        const { moduleSpecifier, importClause, isTypeOnly, exportClause } = node as unknown as {
          moduleSpecifier?: Node; isTypeOnly?: boolean; exportClause?: unknown;
          importClause?: { phaseModifier?: SyntaxKind; name?: Node; namedBindings?: { kind: SyntaxKind; elements?: readonly { name: Node; propertyName?: Node; isTypeOnly?: boolean }[] } };
        };
        const specifier = textOf(moduleSpecifier);
        if (specifier === undefined || isTypeOnly || importClause?.phaseModifier === SyntaxKind.TypeKeyword) continue;
        if (OF_TIMERS.test(specifier)) accepted.place(node, "setTimeout");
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
        if (specifier !== undefined && OF_TIMERS.test(specifier)) accepted.place(node, "setTimeout");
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
        // Of a timer of the run, not of a member of that name of another object.
        const timer = first && TIMERS.has(called!) ? await loader(callee) : undefined;
        if (timer && !await writtenFunction(first!)) accepted.place(node, timer);
        const loading = callee.kind === SyntaxKind.ImportKeyword
          || (callee.kind === SyntaxKind.Identifier && loaders.has(called!))
          || await loader(callee) === "require"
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
        if (OF_TIMERS.test(specifier)) accepted.place(node, "setTimeout");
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
          // Listed as handed over (allowed.ts).
          if (handedAsDesignType(node)) continue;
        }
        return node;
      }
    }
  }
  return undefined;
}
