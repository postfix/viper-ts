// The ways from a file to a module object, to `process` and to the function `Function` that are known to lead
// nowhere. Every other way counts, also one that nobody has named.
import { NodeFlags, SyntaxKind, type BinaryExpression, type Identifier, type Node, type SourceFile } from "typescript/ast";
import { SignatureKind, TypeFlags, isUnionType, type Checker, type Type } from "typescript/async";
import { handedAsDesignType, inEmittedHelper } from "./helpers.ts";
import { due, turn } from "./math.ts";
import { bare, loose, outer, target, wrapped } from "./reached.ts";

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
// Members that hand out a property, or an object that has `constructor`, by a name that the run gives.
const HANDS_OUT = new Set(["getOwnPropertyDescriptor", "getOwnPropertyDescriptors", "getPrototypeOf", "__lookupGetter__", "__lookupSetter__"]);
const LOGICAL_ASSIGN = new Set([SyntaxKind.BarBarEqualsToken, SyntaxKind.AmpersandAmpersandEqualsToken, SyntaxKind.QuestionQuestionEqualsToken]);
// Whether the object or array literal is assigned to: its names are then read.
function isPattern(literal: Node): boolean {
  let at = literal;
  for (;;) {
    const parent = at.parent;
    if (parent.kind === SyntaxKind.BinaryExpression) {
      const { left, operatorToken: { kind } } = parent as BinaryExpression;
      return left === at && kind === SyntaxKind.EqualsToken;
    }
    if (parent.kind === SyntaxKind.ForOfStatement) return (parent as unknown as { initializer: Node }).initializer === at;
    if (parent.kind !== SyntaxKind.ObjectLiteralExpression && parent.kind !== SyntaxKind.ArrayLiteralExpression
      && parent.kind !== SyntaxKind.PropertyAssignment && parent.kind !== SyntaxKind.SpreadElement
      && parent.kind !== SyntaxKind.SpreadAssignment && parent.kind !== SyntaxKind.ParenthesizedExpression) return false;
    at = parent;
  }
}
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
  SyntaxKind.PrefixUnaryExpression, SyntaxKind.PostfixUnaryExpression, SyntaxKind.DeleteExpression]);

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
  // A tag gets the values of its template as they are.
  if (parent.kind === SyntaxKind.TemplateSpan) return value.parent.parent.parent.kind !== SyntaxKind.TaggedTemplateExpression;
  if (USED_UP.has(parent.kind)) return true;
  if (parent.kind === SyntaxKind.ConditionalExpression) return (value.parent as unknown as { condition: Node }).condition === value;
  if (parent.kind !== SyntaxKind.BinaryExpression) return false;
  const { operatorToken: { kind }, left } = value.parent as BinaryExpression;
  // `x[k] ||= y` gives the value of `x[k]` on.
  if (LOGICAL_ASSIGN.has(kind)) return left === value && usedUp(wrapped(value.parent));
  // `y += x[k]` and the other arithmetic ones give a text or a number.
  if (assigns(kind)) return left === value || kind !== SyntaxKind.EqualsToken;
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

// Whether the prototype of a built-in, where it is named on the value, is only read or compared. What is written
// there runs with every value of its kind as `this`.
function prototypeStays(holder: Node, declared: ReadonlySet<string | undefined>): boolean {
  const value = wrapped(holder);
  const up = value.parent;
  if (access(up) && loose(up).expression === value) return keyOf(up) !== "prototype" || sharedStays(up, declared);
  const parent = loose(up);
  if (parent.kind !== SyntaxKind.VariableDeclaration || parent.initializer !== value || parent.name!.kind !== SyntaxKind.ObjectBindingPattern) return true;
  const { elements } = parent.name as unknown as { elements: readonly { propertyName?: Node; name: Node }[] };
  return elements.every(({ propertyName, name }) => loose(propertyName ?? name).text !== "prototype");
}

// The global objects whose prototypes every object or every function shares, a module object and `Math` too. What
// is written there runs with each of them as `this` when it is converted.
const SHARING = new Set(["Object", "Function"]);

// Whether the member is written, deleted or counted up where it stands.
function writes(member: Node): boolean {
  const up = member.parent;
  return target(member) || up.kind === SyntaxKind.DeleteExpression || up.kind === SyntaxKind.PostfixUnaryExpression
    || (up.kind === SyntaxKind.PrefixUnaryExpression
      && (loose(up).operator === SyntaxKind.PlusPlusToken || loose(up).operator === SyntaxKind.MinusMinusToken))
    || ((up.kind === SyntaxKind.ForInStatement || up.kind === SyntaxKind.ForOfStatement) && loose(up).initializer === member);
}

// Whether `Object.prototype` leads nowhere where it stands: a member of it is read, or it is compared, or an object
// is made on it.
function sharedStays(prototype: Node, declared: ReadonlySet<string | undefined>): boolean {
  const value = wrapped(prototype);
  const parent = loose(value.parent);
  if (access(value.parent) && parent.expression === value) {
    return !writes(wrapped(value.parent));
  }
  const callee = parent.kind === SyntaxKind.CallExpression && parent.arguments![0] === value ? loose(bare(parent.expression!)) : undefined;
  if (callee?.kind === SyntaxKind.PropertyAccessExpression && loose(callee.name!).text === "create"
    && loose(callee.expression!).text === "Object" && !declared.has("Object")) return true;
  // The second argument of `setPrototypeOf` is not written.
  const setter = parent.kind === SyntaxKind.CallExpression && parent.arguments![1] === value ? loose(bare(parent.expression!)) : undefined;
  if (setter?.kind === SyntaxKind.PropertyAccessExpression && loose(setter.name!).text === "setPrototypeOf"
    && loose(setter.expression!).text === "Object" && !declared.has("Object")) return true;
  return usedUp(value);
}

// Whether `Object` or `Function` as a value gives nobody its prototype: a member of it is read by another name, or
// it is called, extended or compared.
function sharingStays(name: Node, declared: ReadonlySet<string | undefined>): boolean {
  const value = wrapped(name);
  const parent = loose(value.parent);
  if (access(value.parent) && parent.expression === value) {
    // Their members are not written: the compiler's helpers and this check call what they hold by its name.
    return keyOf(value.parent) !== "prototype" ? !writes(wrapped(value.parent)) : sharedStays(value.parent, declared);
  }
  // Another use of `Function` as a value is judged with the code that no file holds (foreign.ts).
  if (loose(name).text === "Function") return true;
  if ((parent.kind === SyntaxKind.CallExpression || parent.kind === SyntaxKind.NewExpression) && parent.expression === value) return true;
  if (parent.kind === SyntaxKind.ExpressionWithTypeArguments || parent.kind === SyntaxKind.HeritageClause) return true;
  // A pattern that takes other members by their names.
  if (parent.kind === SyntaxKind.VariableDeclaration && parent.initializer === value && parent.name!.kind === SyntaxKind.ObjectBindingPattern) {
    const { elements } = parent.name as unknown as { elements: readonly { dotDotDotToken?: Node; propertyName?: Node; name: Node }[] };
    return elements.every(({ dotDotDotToken, propertyName, name: own }) =>
      !dotDotDotToken && loose(propertyName ?? own).text !== "prototype");
  }
  return usedUp(value);
}

// A name of a member or of a declaration, a type, a label and a tag of JSX are no values.
function standsForValue(node: Identifier): boolean {
  const parent = loose(node.parent);
  return !((parent.name === node && parent.kind !== SyntaxKind.ShorthandPropertyAssignment)
    || (node.parent as unknown as { propertyName?: Node }).propertyName === node
    || (node.parent as unknown as { label?: Node }).label === node
    || (node.parent as unknown as { tagName?: Node }).tagName === node && /^[a-z]/.test(node.text)
    || typeNode(node.parent) || parent.kind === SyntaxKind.QualifiedName || parent.kind === SyntaxKind.TypeOfExpression
    || parent.kind === SyntaxKind.ExportSpecifier || parent.kind === SyntaxKind.MetaProperty);
}

// Whether the value is what a call names.
const called = (value: Node) => loose(value.parent).kind === SyntaxKind.CallExpression && loose(value.parent).expression === value;

// What a search is told of the places that it accepts.
export interface Accepted {
  // `taken`: a built-in is taken as a value there, so the place stands for every use of it.
  place(node: Node, taken?: string): void;
  // A built-in that is handed to other code at the place as a design type.
  handed(node: Node, name: string): void;
}

// The first place in the file that is none of the ways that are known to lead nowhere.
// What can hand out a property by a name that only the run knows is not refused: the claim lists the place.
export async function beyondList(checker: Checker, file: SourceFile, nodes: readonly Node[], accepted: Accepted): Promise<Node | undefined> {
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
    // `{ process }` names a value that is not the symbol of the member.
    const symbol = name.parent.kind === SyntaxKind.ShorthandPropertyAssignment
      ? await checker.getShorthandAssignmentValueSymbol(name.parent) : symbolOf.get(name);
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
  // Whether the name is not one that code of the files gives a value to.
  const builtIn = async (name: Identifier) => {
    for (const handle of symbolOf.get(name)?.declarations ?? []) {
      const one = await handle.resolve();
      if (one && one.kind !== SyntaxKind.SourceFile && !one.getSourceFile().isDeclarationFile
        && !loose(one).modifiers?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword)
        && !(one.parent?.parent as unknown as { modifiers?: readonly { kind: SyntaxKind }[] } | undefined)?.modifiers
          ?.some(({ kind }) => kind === SyntaxKind.DeclareKeyword)) return false;
    }
    return true;
  };
  // Whether the key is a number by what makes it, not by what its type says, and so is no name. A symbol is not
  // taken as one: what `Symbol` is can be written.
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
    if (at.kind !== SyntaxKind.Identifier) return false;
    const symbol = symbolOf.get(at);
    if (!symbol || symbol.declarations.length !== 1) return false;
    if (seen.has(symbol.id)) return true;
    seen.add(symbol.id);
    const one = await symbol.declarations[0]!.resolve();
    const initializer = one?.kind === SyntaxKind.VariableDeclaration && one.getSourceFile() === file ? loose(one).initializer : undefined;
    if (!initializer || !await noName(initializer, seen)) return false;
    // A variable that other files can write: one that is exported, or one at the top of a script.
    const statement = one!.parent.parent;
    if (statement?.kind === SyntaxKind.VariableStatement && (loose(statement).modifiers?.some(({ kind }) => kind === SyntaxKind.ExportKeyword)
      || (sloppy && statement.parent.kind === SyntaxKind.SourceFile))) return false;
    // `({ i } = o)` and `export { i }` write or name it under another symbol.
    if (identifiers.some((use) => use.text === (at as Identifier).text && (use.parent.kind === SyntaxKind.ExportSpecifier
      || (use.parent.kind === SyntaxKind.ShorthandPropertyAssignment && isPattern(use.parent.parent))))) return false;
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
  // A read by a name that the text does not show: the claim lists its place.
  const listed = async (name: Node) => textOf(bare(name)) === undefined && !await noName(name);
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
      if (SHARING.has(key)) return sharingStays(wrapped(value.parent), declared);
      if (!GLOBAL_OBJECTS.has(key)) return prototypeStays(value.parent, declared);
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
        // Every use of `Reflect`, under whatever name it is then called.
        if (text === "Reflect" && !typeNode(node.parent!) && parent!.kind !== SyntaxKind.QualifiedName && await builtIn(node as Identifier)) {
          // Also `globalThis.Reflect`.
          const value = wrapped(access(node.parent!) && parent!.name === node ? node.parent! : node);
          const member = access(value.parent) && loose(value.parent).expression === value ? wrapped(value.parent) : undefined;
          // A test of it takes nothing, and a call of a member reads where it stands.
          if (usedUp(value) || (member && (called(member) || usedUp(member)))) accepted.place(node);
          else accepted.place(node, member && keyOf(value.parent) !== undefined ? `Reflect.${keyOf(value.parent)}` : "Reflect");
        }
        // `Object` and `Function` as a design type: the place is exact, whoever receives the value.
        if (SHARING.has(text) && standsForValue(node as Identifier) && handedAsDesignType(node) && await builtIn(node as Identifier)) {
          accepted.handed(node, text);
          continue;
        }
        // `Object` and `Function` of the run, unless the file declares the name itself.
        if (standsForValue(node as Identifier) && await builtIn(node as Identifier)
          && !(SHARING.has(text) ? sharingStays(node, declared) : prototypeStays(node, declared))) return node;
        if (JUDGED_ELSEWHERE.has(text) || text in HARMLESS_GLOBALS) continue;
        if (!standsForValue(node as Identifier) || !await free(node as Identifier)) continue;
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
      case SyntaxKind.ComputedPropertyName: {
        // `({ [key]: c } = f)` reads a member as `f[key]` does.
        if (parent!.kind === SyntaxKind.PropertyAssignment && isPattern(node.parent!.parent!)
          && await listed((node as unknown as { expression: Node }).expression)) accepted.place(node);
        continue;
      }
      case SyntaxKind.PropertyAssignment:
      case SyntaxKind.ShorthandPropertyAssignment: {
        // `({ constructor: c } = f)` names what it reads.
        const name = (node as unknown as { name: Node }).name;
        const taken = loose(name).text;
        if (name.kind !== SyntaxKind.ComputedPropertyName && taken !== undefined && isPattern(node.parent!)) {
          if (taken === "constructor" || taken === "__proto__" || MEMBERS.has(taken)) return node;
          if (HANDS_OUT.has(taken)) accepted.place(node, taken);
        }
        continue;
      }
      case SyntaxKind.BindingElement: {
        const { propertyName, name } = node as unknown as { propertyName?: Node; name: Node };
        // An element that is left out of an array pattern has no name.
        const taken = (propertyName ?? name) && loose(propertyName ?? name).text;
        if (node.parent!.kind !== SyntaxKind.ObjectBindingPattern) continue;
        if (taken === "constructor" || taken === "__proto__" || MEMBERS.has(taken!)) return node;
        // `const { [key]: c } = f` reads a member as `f[key]` does.
        if (propertyName?.kind === SyntaxKind.ComputedPropertyName) {
          if (await listed((propertyName as unknown as { expression: Node }).expression)) accepted.place(node);
        } else if (HANDS_OUT.has(taken!)) accepted.place(node, taken);
        continue;
      }
      case SyntaxKind.PropertyAccessExpression:
      case SyntaxKind.ElementAccessExpression: {
        const key = keyOf(node);
        const value = wrapped(node);
        const up = loose(value.parent);
        if (key !== undefined && MEMBERS.has(key)) return node;
        if (key === "__proto__" && !usedUp(value)) return node;
        // A call of one whose answer is only compared hands nothing on.
        if (key !== undefined && HANDS_OUT.has(key) && !(called(value) && usedUp(wrapped(value.parent)))) {
          const of = loose(bare(parts.expression!)).text;
          accepted.place(node, called(value) ? undefined : of ? `${of}.${key}` : key);
        }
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
        if (!usedUp(value) && !await noName(argument)) accepted.place(node);
        continue;
      }
      case SyntaxKind.CallExpression: {
        const callee = bare(parts.expression!);
        const [first] = parts.arguments ?? [];
        // `module.require` and `require.main.require` load as `require` does.
        const by = callee.kind === SyntaxKind.PropertyAccessExpression && (loose(callee).name as Identifier).text === "require"
          ? loose(loose(callee).expression!) : undefined;
        const loads = callee.kind === SyntaxKind.ImportKeyword || loose(callee).text === "require"
          || by?.text === "module" || (by?.name as Identifier | undefined)?.text === "main";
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
