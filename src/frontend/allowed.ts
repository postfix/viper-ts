// The ways from a file to a module object, to `process` and to the function `Function` that are known to lead
// nowhere. Every other way counts, also one that nobody has named.
import { NodeFlags, SyntaxKind, type BinaryExpression, type Identifier, type Node, type SourceFile } from "typescript/ast";
import { SignatureKind, TypeFlags, isUnionType, type Checker, type Type } from "typescript/async";
import { inEmittedHelper } from "./helpers.ts";
import { due, turn } from "./math.ts";
import { bare, loose, outer, wrapped } from "./reached.ts";

const names = (text: string) => text.split(" ");
const group = (reason: string, text: string) => Object.fromEntries(names(text).map((name) => [name, reason]));

// The global names of a script in the pinned Node, and why each gives no way to anything that was not there.
export const HARMLESS_GLOBALS: Readonly<Record<string, string>> = {
  ...group("a value of ECMAScript", "Array ArrayBuffer AsyncDisposableStack Atomics BigInt BigInt64Array BigUint64Array Boolean "
    + "DataView Date DisposableStack FinalizationRegistry Float16Array Float32Array Float64Array Infinity Int16Array Int32Array "
    + "Int8Array Intl Iterator JSON Map Math NaN Number Object Promise RegExp Set SharedArrayBuffer String "
    + "Symbol Uint16Array Uint32Array Uint8Array Uint8ClampedArray WeakMap WeakRef WeakSet"),
  ...group("a function or namespace of ECMAScript on values", "decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape "
    + "isFinite isNaN parseFloat parseInt undefined"),
  ...group("reads only from what it is given", "Proxy Reflect"),
  ...group("a web interface that holds data of the program", "AbortController AbortSignal Blob BroadcastChannel ByteLengthQueuingStrategy "
    + "CloseEvent CompressionStream CountQueuingStrategy Crypto CryptoKey CustomEvent DOMException DecompressionStream Event EventTarget File "
    + "FormData Headers MessageChannel MessageEvent MessagePort Navigator ReadableByteStreamController ReadableStream ReadableStreamBYOBReader "
    + "ReadableStreamBYOBRequest ReadableStreamDefaultController ReadableStreamDefaultReader Request Response SubtleCrypto TextDecoder "
    + "TextDecoderStream TextEncoder TextEncoderStream TransformStream TransformStreamDefaultController URL URLPattern URLSearchParams "
    + "WebSocket WritableStream WritableStreamDefaultController WritableStreamDefaultWriter Performance PerformanceEntry PerformanceMark "
    + "PerformanceMeasure PerformanceObserver PerformanceObserverEntryList PerformanceResourceTiming"),
  ...group("a web function or object that takes and gives data", "Buffer atob btoa clearImmediate clearInterval clearTimeout console crypto "
    + "fetch navigator performance queueMicrotask setImmediate setInterval setTimeout structuredClone"),
  ...group("a text", "__dirname __filename"),
  ...group("a test runner calls the function that it is given", "after afterAll afterEach before beforeAll beforeEach describe expect it test"),
};
// `Error.prepareStackTrace` is given the receivers of the calls, so the errors are only made, extended and told apart.
const ERRORS = names("Error EvalError RangeError ReferenceError SyntaxError TypeError URIError AggregateError SuppressedError");
// Names that are judged by how they are used: here, or by the searches for loaders and for code made from text.
const GLOBAL_OBJECTS = new Set(names("globalThis global window self frames parent top"));
export const RESTRICTED_GLOBALS = new Set([...GLOBAL_OBJECTS, ...names("process require module exports arguments eval Function WebAssembly"), ...ERRORS]);
const JUDGED_ELSEWHERE = new Set(names("require module exports arguments eval Function"));
const NOWHERE = new Set([...names("process require module exports eval Function WebAssembly mainModule"), ...ERRORS]);
const PROCESS = new Set(names("env argv platform arch pid version versions execPath cwd exit exitCode nextTick hrtime uptime memoryUsage "
  + "stdout stderr stdin emitWarning"));

// The modules of Node that a program may load, and why no module object, `process` or `Function` comes out of them.
export const HARMLESS_BUILTINS: Readonly<Record<string, string>> = {
  ...group("its functions take and give values and data", "assert assert/strict buffer constants crypto path path/posix path/win32 punycode "
    + "querystring string_decoder url util util/types zlib os tty"),
  ...group("a callback gets data, or an object of this module", "dns dns/promises fs fs/promises stream stream/consumers stream/promises "
    + "stream/web timers timers/promises readline readline/promises"),
  ...group("a listener gets what an emitter of this module or of the program gives it", "events http http2 https net tls dgram console"),
};
// Modules of which only these names lead nowhere.
export const LIMITED_BUILTINS: Readonly<Record<string, ReadonlySet<string>>> = {
  // Only `performance`, which is the global object of that name.
  perf_hooks: new Set(["performance"]),
  // The members that `process` is harmless by, filled in below.
  process: PROCESS,
  // Judged with the searches for loaders.
  module: new Set(["createRequire", "builtinModules", "isBuiltin"]),
};
export const REFUSED_BUILTINS = new Set(names("async_hooks child_process cluster diagnostics_channel domain inspector inspector/promises repl "
  + "sys trace_events v8 vm wasi worker_threads node:sea node:sqlite node:test node:test/reporters"));
// Members that lead away, whatever they are read from.
const MEMBERS = new Set(["prepareStackTrace", "setEngine", "mainModule"]);
// Calls that only ask whether a text is among others.
const ASKS = new Set(["hasOwnProperty", "hasOwn", "includes", "indexOf", "has"]);
// What takes a value and gives a text, a number or a truth.
const COMPARES = new Set([
  SyntaxKind.EqualsEqualsToken, SyntaxKind.EqualsEqualsEqualsToken, SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken, SyntaxKind.InstanceOfKeyword, SyntaxKind.InKeyword,
]);
const USED_UP = new Set([SyntaxKind.IfStatement, SyntaxKind.TypeOfExpression, SyntaxKind.ExpressionStatement,
  SyntaxKind.PrefixUnaryExpression, SyntaxKind.PostfixUnaryExpression, SyntaxKind.TemplateSpan, SyntaxKind.DeleteExpression]);

const ARITHMETIC = new Set([SyntaxKind.MinusToken, SyntaxKind.AsteriskToken, SyntaxKind.SlashToken, SyntaxKind.PercentToken,
  SyntaxKind.AsteriskAsteriskToken, SyntaxKind.BarToken, SyntaxKind.AmpersandToken, SyntaxKind.CaretToken,
  SyntaxKind.LessThanLessThanToken, SyntaxKind.GreaterThanGreaterThanToken, SyntaxKind.GreaterThanGreaterThanGreaterThanToken]);
const ARITHMETIC_ASSIGN = new Set([SyntaxKind.MinusEqualsToken, SyntaxKind.AsteriskEqualsToken, SyntaxKind.SlashEqualsToken,
  SyntaxKind.PercentEqualsToken]);
const textOf = (node: Node | undefined) => (node && (node.kind === SyntaxKind.StringLiteral
  || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral) ? loose(node).text : undefined);
const assigns = (kind: SyntaxKind) => kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment;
const typeNode = (node: Node) => node.kind >= SyntaxKind.FirstTypeNode && node.kind <= SyntaxKind.LastTypeNode;
const access = (node: Node) => node.kind === SyntaxKind.PropertyAccessExpression || node.kind === SyntaxKind.ElementAccessExpression;
const keyOf = (node: Node) => (node.kind === SyntaxKind.PropertyAccessExpression ? (loose(node).name as Identifier).text
  : textOf(bare((node as unknown as { argumentExpression: Node }).argumentExpression)));

// Whether the value is only tested, compared or computed with where it stands.
function usedUp(value: Node): boolean {
  const parent = loose(value.parent);
  if (USED_UP.has(parent.kind)) return true;
  if (parent.kind === SyntaxKind.ConditionalExpression) return (value.parent as unknown as { condition: Node }).condition === value;
  if (parent.kind !== SyntaxKind.BinaryExpression) return false;
  const { operatorToken: { kind }, left } = value.parent as BinaryExpression;
  if (assigns(kind)) return left === value;
  if (kind === SyntaxKind.AmpersandAmpersandToken) return left === value;
  // `(x[k] ?? 0) + 1`: what the whole gives is what counts.
  if (kind === SyntaxKind.BarBarToken || kind === SyntaxKind.QuestionQuestionToken) return usedUp(wrapped(value.parent));
  if (kind === SyntaxKind.CommaToken) return false;
  return true;
}

// Whether an error constructor is only used to make, extend or recognise errors.
function errorStays(name: Node): boolean {
  const value = wrapped(name);
  const parent = loose(value.parent);
  if ((parent.kind === SyntaxKind.NewExpression || parent.kind === SyntaxKind.CallExpression) && parent.expression === value) return true;
  if (parent.kind === SyntaxKind.ExpressionWithTypeArguments || parent.kind === SyntaxKind.HeritageClause) return true;
  if (parent.kind === SyntaxKind.BinaryExpression) return COMPARES.has((value.parent as BinaryExpression).operatorToken.kind);
  if (parent.kind === SyntaxKind.TypeOfExpression) return true;
  // `Error.captureStackTrace(this, X)` writes on what it is given.
  const call = access(value.parent) && parent.expression === value ? loose(wrapped(value.parent).parent) : undefined;
  return call?.kind === SyntaxKind.CallExpression && keyOf(value.parent) === "captureStackTrace" && call.expression === wrapped(value.parent);
}

// Whether `process` leads nowhere where it stands.
function processStays(name: Node): boolean {
  const value = wrapped(name);
  const parent = loose(value.parent);
  if (access(value.parent) && parent.expression === value) {
    const key = keyOf(value.parent)!;
    if (PROCESS.has(key)) return true;
    // A listener that is an arrow function has no `this` of the process.
    const call = loose(wrapped(value.parent).parent);
    // They give `process` back, so the call is a statement of its own.
    return (key === "on" || key === "once") && call.kind === SyntaxKind.CallExpression && call.arguments![1]?.kind === SyntaxKind.ArrowFunction
      && loose(wrapped(wrapped(value.parent).parent).parent).kind === SyntaxKind.ExpressionStatement;
  }
  if (parent.kind === SyntaxKind.VariableDeclaration && parent.name!.kind === SyntaxKind.ObjectBindingPattern) {
    const { elements } = parent.name as unknown as { elements: readonly { dotDotDotToken?: Node; propertyName?: Node; name: Node }[] };
    return elements.every(({ dotDotDotToken, propertyName, name: own }) => !dotDotDotToken && PROCESS.has(loose(propertyName ?? own).text!));
  }
  return usedUp(value);
}

// The first place in the file that is none of the ways that are known to lead nowhere.
export async function beyondList(checker: Checker, file: SourceFile, nodes: readonly Node[]): Promise<Node | undefined> {
  const identifiers = nodes.filter((node): node is Identifier => node.kind === SyntaxKind.Identifier);
  const declared = new Set(nodes.flatMap((node) => {
    const { name } = node as unknown as { name?: Node };
    return name && !access(node) && node.kind !== SyntaxKind.ShorthandPropertyAssignment
      && node.kind !== SyntaxKind.PropertyAssignment ? [loose(name).text] : [];
  }));
  const symbols = await checker.getSymbolAtLocation(identifiers);
  const symbolOf = new Map<Node, (typeof symbols)[number]>(identifiers.map((name, i) => [name, symbols[i]]));
  // Whether the name stands for what the program that runs gives it, and not for a value of the files. A name that
  // the files declare has what code that was read, or the assumption on the other code, puts there; a name of
  // `RESTRICTED_GLOBALS` also where `declare` or a declaration file says that it is there.
  const free = async (name: Identifier) => {
    if (name.parent.kind === SyntaxKind.ShorthandPropertyAssignment) return !declared.has(name.text);
    const symbol = symbolOf.get(name);
    for (const handle of symbol?.declarations ?? []) {
      const one = await handle.resolve();
      if (!one || one.kind === SyntaxKind.SourceFile) continue;
      if (!RESTRICTED_GLOBALS.has(name.text)) return false;
      if (one.getSourceFile().isDeclarationFile) continue;
      if (loose(one).modifiers?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword)
        || (one.parent?.parent as unknown as { modifiers?: readonly { kind: SyntaxKind }[] } | undefined)?.modifiers?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword)) continue;
      return false;
    }
    return true;
  };
  // Whether the value is known to be no function: a member of it that is not named is then not `Function`. What a
  // variable was given counts too, so that a type that is written beside it does not stand alone.
  const plain = async (of: Node): Promise<boolean> => {
    const callable = async (type: Type | undefined): Promise<boolean> => {
      // `never` is what the compiler makes of an element of an empty list: it says nothing of the value.
      if (!type || type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter | TypeFlags.Never)) return true;
      if (isUnionType(type)) {
        for (const part of await type.getTypes()) if (await callable(part)) return true;
        return false;
      }
      // `Function` and `Object` have no signature and can be any function.
      return ["Function", "CallableFunction", "NewableFunction", "Object", "{}", "object"].includes(await checker.typeToString(type))
        || (await checker.getSignaturesOfType(type, SignatureKind.Call)).length > 0
        || (await checker.getSignaturesOfType(type, SignatureKind.Construct)).length > 0;
    };
    // A constant that is `{}` or a list written there is no function, though the type `{}` allows one.
    if (of.kind === SyntaxKind.Identifier) {
      const declarations = await Promise.all((symbolOf.get(of)?.declarations ?? []).map((one) => one.resolve()));
      if (declarations.length === 1 && declarations[0]?.kind === SyntaxKind.VariableDeclaration
        && declarations[0].parent.parent?.kind === SyntaxKind.VariableStatement
        && (declarations[0].parent as unknown as { flags: number }).flags & NodeFlags.Const) {
        const given = loose(declarations[0]).initializer?.kind;
        if (given === SyntaxKind.ObjectLiteralExpression || given === SyntaxKind.ArrayLiteralExpression) return true;
        // `Object.create(null)` has no members at all.
        const made = loose(declarations[0]).initializer;
        const callee = made && bare(made).kind === SyntaxKind.CallExpression ? loose(bare(made)).expression! : undefined;
        if (callee && loose(callee).expression?.kind === SyntaxKind.Identifier && loose(loose(callee).expression!).text === "Object"
          && (loose(callee).name as Identifier | undefined)?.text === "create"
          && loose(bare(made!)).arguments![0]?.kind === SyntaxKind.NullKeyword) return true;
      }
    }
    if (await callable(await checker.getTypeAtLocation(of))) return false;
    if (of.kind !== SyntaxKind.Identifier) return true;
    for (const handle of symbolOf.get(of)?.declarations ?? []) {
      const one = await handle.resolve();
      const given = one?.kind === SyntaxKind.VariableDeclaration ? loose(one).initializer : undefined;
      // `{}` and a list that are written there are no functions, whatever their types are called.
      if (given && bare(given).kind !== SyntaxKind.ObjectLiteralExpression && bare(given).kind !== SyntaxKind.ArrayLiteralExpression
        && await callable(await checker.getTypeAtLocation(bare(given)))) return false;
    }
    return true;
  };
  // Whether the key is a number or a symbol by what makes it, not by what its type says, and so is not the name
  // `constructor`.
  const noName = async (node: Node, seen = new Set<unknown>()): Promise<boolean> => {
    const at = bare(node);
    if (at.kind === SyntaxKind.NumericLiteral || at.kind === SyntaxKind.BigIntLiteral
      || at.kind === SyntaxKind.PostfixUnaryExpression) return true;
    if (at.kind === SyntaxKind.PrefixUnaryExpression) {
      return (at as unknown as { operator: SyntaxKind }).operator !== SyntaxKind.ExclamationToken;
    }
    if (at.kind === SyntaxKind.BinaryExpression) {
      const { left, right, operatorToken: { kind } } = at as BinaryExpression;
      return ARITHMETIC.has(kind) || (kind === SyntaxKind.PlusToken && await noName(left, seen) && await noName(right, seen));
    }
    const symbolCall = at.kind === SyntaxKind.CallExpression ? loose(at).expression! : at;
    if (!declared.has("Symbol") && (symbolCall.kind === SyntaxKind.PropertyAccessExpression
      ? loose(loose(symbolCall).expression!).text === "Symbol"
      : at.kind === SyntaxKind.CallExpression && loose(symbolCall).text === "Symbol")) return true;
    if (at.kind !== SyntaxKind.Identifier) return false;
    const symbol = symbolOf.get(at);
    if (!symbol || symbol.declarations.length !== 1) return false;
    if (seen.has(symbol.id)) return true;
    seen.add(symbol.id);
    const one = await symbol.declarations[0]!.resolve();
    const initializer = one?.kind === SyntaxKind.VariableDeclaration && one.getSourceFile() === file ? loose(one).initializer : undefined;
    if (!initializer || !await noName(initializer, seen)) return false;
    // Every value that the variable is given later.
    for (const use of identifiers) {
      if (symbolOf.get(use)?.id !== symbol.id || use.parent === one) continue;
      const value = wrapped(use);
      const parent = loose(value.parent);
      if (parent.kind === SyntaxKind.ShorthandPropertyAssignment || parent.kind === SyntaxKind.ArrayLiteralExpression
        || parent.kind === SyntaxKind.PropertyAssignment || parent.kind === SyntaxKind.SpreadElement
        || parent.kind === SyntaxKind.ForInStatement || parent.kind === SyntaxKind.ForOfStatement) return false;
      if (parent.kind !== SyntaxKind.BinaryExpression) continue;
      const { left, right, operatorToken: { kind } } = value.parent as BinaryExpression;
      if (left === value && assigns(kind) && !(await noName(right, seen)) && !ARITHMETIC_ASSIGN.has(kind)) return false;
    }
    return true;
  };
  // A file that is no module and not strict: there `this` of a plain call is the global object.
  const sloppy = !file.statements.some((statement) => statement.kind === SyntaxKind.ImportDeclaration
    || statement.kind === SyntaxKind.ExportDeclaration || statement.kind === SyntaxKind.ExportAssignment
    || loose(statement).modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)
    || (statement.kind === SyntaxKind.ExpressionStatement && textOf(loose(statement).expression) === "use strict"));
  const globalUse = (name: Node) => {
    let value = wrapped(name);
    while (access(value.parent) && loose(value.parent).expression === value) {
      const key = keyOf(value.parent);
      if (key === undefined) return false;
      if (key === "process") return processStays(wrapped(value.parent));
      if (NOWHERE.has(key)) return usedUp(wrapped(value.parent));
      if (!GLOBAL_OBJECTS.has(key)) return true;
      value = wrapped(value.parent);
    }
    return usedUp(value);
  };
  // Whether a load of the module is one of those that lead nowhere; `taken` are the names that are taken from it.
  const builtin = (specifier: string, taken: readonly string[] | undefined) => {
    const bareName = specifier.replace(/^node:/, "");
    const name = REFUSED_BUILTINS.has(specifier) ? specifier : bareName;
    if (name in HARMLESS_BUILTINS) return !taken?.some((one) => MEMBERS.has(one));
    if (taken?.some((one) => MEMBERS.has(one))) return false;
    const limit = LIMITED_BUILTINS[name];
    if (limit) return name === "module" || (taken !== undefined && taken.every((one) => limit.has(one)));
    return !REFUSED_BUILTINS.has(name) && !specifier.startsWith("node:");
  };
  const patternNames = (pattern: Node) => {
    const { elements } = pattern as unknown as { elements: readonly { dotDotDotToken?: Node; propertyName?: Node; name: Node }[] };
    return pattern.kind !== SyntaxKind.ObjectBindingPattern || elements.some(({ dotDotDotToken }) => dotDotDotToken) ? undefined
      : elements.map(({ propertyName, name }) => loose(propertyName ?? name).text!);
  };

  for (const node of nodes) {
    if (due()) await turn();
    if (inEmittedHelper(node, file)) continue;
    const parts = loose(node);
    const parent = node.parent && loose(node.parent);
    switch (node.kind) {
      case SyntaxKind.Identifier: {
        const { text } = node as Identifier;
        if (JUDGED_ELSEWHERE.has(text) || text in HARMLESS_GLOBALS) continue;
        // A name of a member or of a declaration, a type, a label and a tag of JSX are no values.
        if ((parent!.name === node && parent!.kind !== SyntaxKind.ShorthandPropertyAssignment)
          || (node.parent as unknown as { propertyName?: Node }).propertyName === node
          || (node.parent as unknown as { label?: Node }).label === node
          || (node.parent as unknown as { tagName?: Node }).tagName === node && /^[a-z]/.test(text)
          || typeNode(node.parent) || parent!.kind === SyntaxKind.QualifiedName || parent!.kind === SyntaxKind.TypeOfExpression
          || parent!.kind === SyntaxKind.ExportSpecifier || parent!.kind === SyntaxKind.MetaProperty
          || !await free(node as Identifier)) continue;
        if (ERRORS.includes(text)) {
          if (!errorStays(node)) return node;
        } else if (text === "process") {
          if (!processStays(node)) return node;
        } else if (GLOBAL_OBJECTS.has(text)) {
          if (!globalUse(node)) return node;
        } else if (text === "WebAssembly") return node;
        // Nothing declares it, so it is not there unless Node or a runner of tests gives it. Only a test of it, as
        // of a flag that a bundler sets, hands nothing on.
        else if (!usedUp(wrapped(node))) return node;
        continue;
      }
      case SyntaxKind.ThisKeyword: {
        if (!sloppy) continue;
        let at: Node = outer(node);
        while (at.kind !== SyntaxKind.SourceFile && at.kind !== SyntaxKind.FunctionDeclaration && at.kind !== SyntaxKind.FunctionExpression
          && at.kind !== SyntaxKind.MethodDeclaration && at.kind !== SyntaxKind.Constructor && at.kind !== SyntaxKind.GetAccessor
          && at.kind !== SyntaxKind.SetAccessor && at.kind !== SyntaxKind.PropertyDeclaration) at = outer(at);
        if ((at.kind === SyntaxKind.FunctionDeclaration || at.kind === SyntaxKind.FunctionExpression) && !globalUse(node)) return node;
        continue;
      }
      case SyntaxKind.StringLiteral:
      case SyntaxKind.NoSubstitutionTemplateLiteral: {
        // The name as a text, which a call can read a member by.
        if (parts.text !== "constructor" || parent!.name === node || typeNode(node.parent!) || parent!.kind === SyntaxKind.CaseClause
          || (parent!.kind === SyntaxKind.BinaryExpression && COMPARES.has((node.parent as BinaryExpression).operatorToken.kind))) continue;
        const callee = parent!.kind === SyntaxKind.CallExpression ? loose(bare(parent!.expression!)) : undefined;
        if (callee?.kind === SyntaxKind.PropertyAccessExpression && ASKS.has((callee.name as Identifier).text)) continue;
        return node;
      }
      case SyntaxKind.BindingElement: {
        const { propertyName, name } = node as unknown as { propertyName?: Node; name: Node };
        // An element that is left out of an array pattern has no name.
        const taken = (propertyName ?? name) && loose(propertyName ?? name).text;
        if (node.parent!.kind !== SyntaxKind.ObjectBindingPattern) continue;
        if (taken === "constructor" || MEMBERS.has(taken!)) return node;
        // `const { [key]: c } = f` reads a member as `f[key]` does.
        const from = loose(node.parent!.parent!).initializer;
        if (propertyName?.kind === SyntaxKind.ComputedPropertyName
          && textOf(bare((propertyName as unknown as { expression: Node }).expression)) === undefined
          && !(from && await plain(bare(from)))) return node;
        continue;
      }
      case SyntaxKind.PropertyAccessExpression:
      case SyntaxKind.ElementAccessExpression: {
        const key = keyOf(node);
        const value = wrapped(node);
        const up = loose(value.parent);
        if (key !== undefined && MEMBERS.has(key)) return node;
        if (key === "__proto__" && !usedUp(value) && !await plain(bare(parts.expression!))) return node;
        if (key === "constructor") {
          // Its name, its prototype and a comparison give nothing that runs; so does a static member of the class.
          if (usedUp(value) || (up.kind === SyntaxKind.PropertyAccessExpression && up.expression === value
            && ["name", "prototype"].includes((up.name as Identifier).text))) continue;
          let at: Node = node;
          while (at.kind !== SyntaxKind.SourceFile && at.kind !== SyntaxKind.ClassDeclaration && at.kind !== SyntaxKind.ClassExpression) at = at.parent;
          const statics = (at as unknown as { members?: readonly { name?: Node; modifiers?: readonly { kind: SyntaxKind }[] }[] }).members
            ?.filter((member) => member.modifiers?.some(({ kind }) => kind === SyntaxKind.StaticKeyword))
            .map((member) => loose(member.name!).text) ?? [];
          if (loose(parts.expression!).kind === SyntaxKind.ThisKeyword && up.kind === SyntaxKind.PropertyAccessExpression
            && statics.includes((up.name as Identifier).text)) continue;
          return node;
        }
        if (key !== undefined || node.kind !== SyntaxKind.ElementAccessExpression) continue;
        // A key that the text does not show can be `constructor`, whatever its type says: a type can be untrue.
        const argument = (node as unknown as { argumentExpression: Node }).argumentExpression;
        if (usedUp(value) || await noName(argument) || await plain(bare(parts.expression!))) continue;
        return node;
      }
      case SyntaxKind.CallExpression: {
        const callee = bare(parts.expression!);
        const [first, second] = parts.arguments ?? [];
        // `Reflect.get(f, key)` reads a member as `f[key]` does.
        if (callee.kind === SyntaxKind.PropertyAccessExpression && second && textOf(bare(second)) === undefined
          && ["Reflect.get", "Reflect.getOwnPropertyDescriptor", "Object.getOwnPropertyDescriptor"]
            .includes(`${loose(loose(callee).expression!).text}.${(loose(callee).name as Identifier).text}`)
          && !usedUp(wrapped(node)) && !await plain(bare(first!))) return node;
        // A descriptor of each member, `constructor` among them.
        if (callee.kind === SyntaxKind.PropertyAccessExpression && (loose(callee).name as Identifier).text === "getOwnPropertyDescriptors"
          && !usedUp(wrapped(node))) return node;
        // `module.require` and `require.main.require` load as `require` does.
        const by = callee.kind === SyntaxKind.PropertyAccessExpression && (loose(callee).name as Identifier).text === "require"
          ? loose(loose(callee).expression!) : undefined;
        const loads = callee.kind === SyntaxKind.ImportKeyword || loose(callee).text === "require"
          || by?.text === "module" || (by?.name as Identifier | undefined)?.text === "main";
        // The prototype of a class that extends `Error` is `Error`.
        if (callee.kind === SyntaxKind.PropertyAccessExpression && (loose(callee).name as Identifier).text === "getPrototypeOf"
          && first && !usedUp(wrapped(node)) && !await plain(bare(first))) return node;
        if (!loads || !first) continue;
        const specifier = textOf(bare(first));
        if (specifier === undefined) return node;
        const holder = loose(wrapped(node).parent);
        const taken = holder.kind === SyntaxKind.VariableDeclaration && holder.name!.kind === SyntaxKind.ObjectBindingPattern
          ? patternNames(holder.name!) : access(wrapped(node).parent) ? [keyOf(wrapped(node).parent) ?? ""] : undefined;
        if (!builtin(specifier, taken)) return node;
        continue;
      }
      case SyntaxKind.ImportDeclaration:
      case SyntaxKind.ExportDeclaration: {
        const { moduleSpecifier, importClause, isTypeOnly, exportClause } = node as unknown as {
          moduleSpecifier?: Node; isTypeOnly?: boolean; exportClause?: { elements?: readonly Named[] };
          importClause?: { phaseModifier?: SyntaxKind; name?: Node; namedBindings?: { elements?: readonly Named[] } };
        };
        const specifier = textOf(moduleSpecifier);
        if (specifier === undefined || isTypeOnly || importClause?.phaseModifier === SyntaxKind.TypeKeyword) continue;
        const elements = importClause?.namedBindings?.elements ?? exportClause?.elements;
        const taken = importClause?.name || !elements ? undefined
          : elements.filter((one) => !one.isTypeOnly).map((one) => loose(one.propertyName ?? one.name).text!);
        // `import "x"` takes nothing from it.
        if (!builtin(specifier, node.kind === SyntaxKind.ImportDeclaration && !importClause ? [] : taken)) return node;
        continue;
      }
      case SyntaxKind.ImportEqualsDeclaration: {
        const specifier = textOf((node as unknown as { moduleReference: { expression?: Node } }).moduleReference.expression);
        if (specifier !== undefined && !builtin(specifier, undefined)) return node;
        continue;
      }
    }
  }
  return undefined;
}

type Named = { name: Node; propertyName?: Node; isTypeOnly?: boolean };
