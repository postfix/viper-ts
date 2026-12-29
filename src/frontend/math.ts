import { setImmediate } from 'node:timers/promises';
// `Math` (doc/viper-ts-m5-rest-design.md, "Math"): the accepted functions and constants, which `Math` the name
// means, and the search of the project for code that changes it.
import { createScanner } from 'typescript/ast/scanner';
import {
  NodeFlags, SyntaxKind, type BinaryExpression, type BindingElement, type ComputedPropertyName, type ElementAccessExpression,
  type Expression, type Identifier, type Node, type PostfixUnaryExpression, type PrefixUnaryExpression,
  type PropertyAccessExpression, type PropertyAssignment, type ShorthandPropertyAssignment, type SourceFile, type Statement,
} from 'typescript/ast';
import {
  isConditionalType, isIndexedAccessType, isSubstitutionType, isTypeParameter, isTypeReference, isUnionType, SymbolFlags, TypeFlags,
  type Checker, type CompilerOptions, type Symbol, type Type,
} from 'typescript/async';

/** By function, the smallest and the largest number of arguments. */
export const MATH_FUNCTIONS: ReadonlyMap<string, readonly [number, number]> = new Map([
  ...['abs', 'sqrt', 'floor', 'ceil', 'trunc', 'round', 'sign'].map((name): [string, [number, number]] => [name, [1, 1]]),
  ['max', [0, 16]], ['min', [0, 16]],
]);
export const MATH_CONSTANTS: ReadonlySet<string> = new Set(['E', 'LN10', 'LN2', 'LOG10E', 'LOG2E', 'PI', 'SQRT1_2', 'SQRT2']);
// ECMA-262 leaves their values to the implementation.
const APPROXIMATED = new Set(['acos', 'acosh', 'asin', 'asinh', 'atan', 'atanh', 'atan2', 'cbrt', 'cos', 'cosh', 'exp',
  'expm1', 'hypot', 'log', 'log1p', 'log2', 'log10', 'pow', 'sin', 'sinh', 'tan', 'tanh']);
// What the library declares on `Math` itself.
const MEMBERS = new Set([...APPROXIMATED, ...MATH_FUNCTIONS.keys(), ...MATH_CONSTANTS,
  'random', 'clz32', 'imul', 'fround', 'f16round', 'sumPrecise']);

/** The globals whose members a target can use and that other code can replace (built-ins design "Shadowed and replaced globals"). */
export type Intrinsic = 'Math' | 'Number' | 'Object';

// The members that a use of the global as a value may name. `prototype` leads to the constructor, so `Number` and
// `Object` do not offer it.
const membersOf = (of: object) => new Set(Object.getOwnPropertyNames(of).filter((one) => !['prototype', 'length', 'name'].includes(one)));
const MEMBERS_OF: Readonly<Record<Intrinsic, ReadonlySet<string>>> = { Math: MEMBERS, Number: membersOf(Number), Object: membersOf(Object) };
// The name of the library's type of each.
const TYPE_OF: Readonly<Record<Intrinsic, string>> = { Math: 'Math', Number: 'NumberConstructor', Object: 'ObjectConstructor' };

/** Why a call of `Math.<name>` that is not accepted is refused. */
export const refusedCall = (name: string) => (APPROXIMATED.has(name) ? `Math.${name} has no exact meaning in ECMAScript`
  : `Math.${name} is not supported`);

/** Whether a file of the program is one of the library files of the compiler. */
export type IsLibrary = (path: string) => Promise<boolean>;

// The files that declare the symbol, each once: a symbol can have as many declarations as the project likes.
const declaringFiles = new WeakMap<Symbol, readonly string[]>();
function pathsOf(symbol: Symbol): readonly string[] {
  let paths = declaringFiles.get(symbol);
  if (!paths) declaringFiles.set(symbol, paths = [...new Set(symbol.declarations.map((declaration) => declaration.path))]);
  return paths;
}

/** The global of that name of the library: no file of the project or of a package declares it, or adds to it. */
export async function isLibrarySymbol(symbol: Symbol | undefined, name: string, isLibrary: IsLibrary): Promise<boolean> {
  if (symbol?.name !== name || symbol.declarations.length === 0) return false;
  for (const path of pathsOf(symbol)) if (!await isLibrary(path)) return false;
  return true;
}

/**
 * The work of the search, and of the other long walks of the project, counted so that tests can bound it without a clock: the nodes and types that were
 * looked at, and the most of them between two turns of the event loop.
 */
export const searchWork = { steps: 0, longest: 0, sinceTurn: 0 };
export const count = () => {
  searchWork.steps++;
  searchWork.longest = Math.max(searchWork.longest, ++searchWork.sinceTurn);
};
// The event loop gets its turn after this much work, so that the time limit and Ctrl+C take effect.
const WORK_BETWEEN_TURNS = 5_000;
export const due = () => searchWork.sinceTurn >= WORK_BETWEEN_TURNS;
export async function turn(): Promise<void> {
  searchWork.sinceTurn = 0;
  await setImmediate();
}

// Without recursion, as expressions nest freely.
// `visit` says whether the children of the node are walked too.
async function walk(root: Node, visit: (node: Node) => boolean): Promise<void> {
  const todo: Node[] = [root];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (due()) await turn();
    count();
    if (!visit(node)) continue;
    const children: Node[] = [];
    node.forEachChild((child) => { children.push(child); });
    for (let i = children.length - 1; i >= 0; i--) todo.push(children[i]!);
  }
}

async function nodesOf(root: Node, wanted: (node: Node) => boolean): Promise<Node[]> {
  const found: Node[] = [];
  await walk(root, (node) => {
    if (wanted(node)) found.push(node);
    return true;
  });
  return found;
}

/**
 * The nodes of the file that are read: those the compiler writes JavaScript for, and after them each decorator that
 * stands on a declaration without JavaScript, with what it writes. One walk of each node.
 */
async function readNodes(file: SourceFile): Promise<Node[]> {
  const written: Node[] = [];
  const decorators: Node[] = [];
  const todo: { node: Node; read: Node[] | undefined }[] = [{ node: file, read: written }];
  for (let next = todo.pop(); next; next = todo.pop()) {
    if (due()) await turn();
    count();
    const { node } = next;
    let { read } = next;
    if (writesNothing(node)) read = undefined;
    else if (!read && node.kind === SyntaxKind.Decorator) read = decorators;
    read?.push(node);
    const children: Node[] = [];
    node.forEachChild((child) => { children.push(child); });
    for (let i = children.length - 1; i >= 0; i--) todo.push({ node: children[i]!, read });
  }
  for (const node of decorators) written.push(node);
  return written;
}

/** The answer of `step` for `node`, or for the first ancestor that has one. Each node is asked once. */
function climbed<T>(answers: WeakMap<Node, T>, node: Node, step: (node: Node) => T | undefined): T {
  const path: Node[] = [];
  let answer = answers.get(node);
  while (answer === undefined) {
    count();
    path.push(node);
    answer = step(node);
    if (answer === undefined) answer = answers.get(node = node.parent);
  }
  for (const passed of path) answers.set(passed, answer);
  return answer;
}

/** The identifiers `Math` under `root` that mean the `Math` of the library, by position and in source order. */
export async function libraryMaths(checker: Checker, isLibrary: IsLibrary, root: Node): Promise<Map<number, Identifier>> {
  const found = await nodesOf(root, (node) => node.kind === SyntaxKind.Identifier && (node as Identifier).text === 'Math') as Identifier[];
  if (found.length === 0) return new Map();
  const symbols = await checker.getSymbolAtLocation(found);
  const result = new Map<number, Identifier>();
  for (const [i, node] of found.entries()) if (await isLibrarySymbol(symbols[i], 'Math', isLibrary)) result.set(node.pos, node);
  return result;
}

/** Whether `Math` in a clause of the function `at` would be read as another value by the compiler. */
export const mathIsHidden = async (checker: Checker, isLibrary: IsLibrary, at: Node): Promise<boolean> =>
  !await isLibrarySymbol(await checker.resolveName('Math', SymbolFlags.Value | SymbolFlags.Alias, at), 'Math', isLibrary);

// The search of the project (design "A changed Math"). It accepts only what it understands: each use of the word
// `Math`, of a name of the global object and of a value that has its type has to be of a listed form, and any
// other use refuses the file.

// The names under which the global object is known.
const GLOBAL_OBJECTS = new Set(['globalThis', 'window', 'self', 'global', 'frames', 'top', 'parent', 'defaultView', 'opener']);
const OF_OBJECT = new Set(Object.getOwnPropertyNames(Object.prototype));
// The names that a declaration without JavaScript must not take over: at run time they still mean the globals.
const WATCHED = new Set([...GLOBAL_OBJECTS, 'Math', 'Number', 'Object']);

const modifiersOf = (node: Node): Node[] => [...(node as unknown as { modifiers?: Iterable<Node> }).modifiers ?? []];
const declaredOnly = (node: Node) => modifiersOf(node).some(({ kind }) => kind === SyntaxKind.DeclareKeyword);

// What the compiler writes no JavaScript for: types, and statements with `declare`. A member of a class with
// `declare` is not one of them: the compiler writes its decorators.
function writesNothing(node: Node): boolean {
  switch (node.kind) {
    case SyntaxKind.InterfaceDeclaration:
    case SyntaxKind.TypeAliasDeclaration:
      return true;
    case SyntaxKind.HeritageClause:
      return (node as unknown as { token: SyntaxKind }).token === SyntaxKind.ImplementsKeyword;
    case SyntaxKind.VariableStatement:
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.ClassDeclaration:
    case SyntaxKind.ModuleDeclaration:
    case SyntaxKind.EnumDeclaration:
      return declaredOnly(node);
    // Its arguments are types; `extends f<T>` writes `f`.
    case SyntaxKind.ExpressionWithTypeArguments:
      return false;
    default:
      return node.kind >= SyntaxKind.FirstTypeNode && node.kind <= SyntaxKind.LastTypeNode;
  }
}

/** The names of `Math` and of the global object that `file` declares without JavaScript, as identifiers. */
export async function declaredNames(file: SourceFile): Promise<Identifier[]> {
  const names: Identifier[] = [];
  // One walk: `@ts-ignore` lets `declare` stand inside `declare`, which TS1038 refuses otherwise.
  const todo: { node: Node; declared: boolean }[] = [{ node: file, declared: false }];
  for (let next = todo.pop(); next; next = todo.pop()) {
    if (due()) await turn();
    count();
    const { node } = next;
    const declared = next.declared || writesNothing(node) && declaredOnly(node);
    const { name } = node as unknown as { name?: Identifier };
    if (declared && name?.kind === SyntaxKind.Identifier && WATCHED.has(name.text) && (node.kind === SyntaxKind.VariableDeclaration
      || node.kind === SyntaxKind.FunctionDeclaration || node.kind === SyntaxKind.ClassDeclaration
      || node.kind === SyntaxKind.ModuleDeclaration || node.kind === SyntaxKind.EnumDeclaration)) names.push(name);
    const children: Node[] = [];
    node.forEachChild((child) => { children.push(child); });
    for (let i = children.length - 1; i >= 0; i--) todo.push({ node: children[i]!, declared });
  }
  return names;
}

const isAssignment = (kind: SyntaxKind) => kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment;

// Whether the expression `node` is written: by an assignment, also inside a pattern, `++`, `--` or `delete`, or as
// the target of a loop.
const writes = new WeakMap<Node, boolean>();
const written = (node: Node): boolean => climbed(writes, node, writtenHere);
// The answer at this node, or nothing when that of its parent is the answer.
function writtenHere(node: Node): boolean | undefined {
  const parent = node.parent;
  switch (parent.kind) {
    case SyntaxKind.ParenthesizedExpression:
    case SyntaxKind.AsExpression:
    case SyntaxKind.SatisfiesExpression:
    case SyntaxKind.TypeAssertionExpression:
    case SyntaxKind.NonNullExpression:
    case SyntaxKind.ArrayLiteralExpression:
    case SyntaxKind.ObjectLiteralExpression:
    case SyntaxKind.SpreadElement:
    case SyntaxKind.SpreadAssignment:
      return undefined;
    case SyntaxKind.PropertyAssignment:
      return (parent as unknown as { initializer: Node }).initializer === node ? undefined : false;
    case SyntaxKind.BinaryExpression: {
      const { left, operatorToken } = parent as BinaryExpression;
      return left === node && isAssignment(operatorToken.kind);
    }
    case SyntaxKind.ForOfStatement:
    case SyntaxKind.ForInStatement:
      return (parent as unknown as { initializer: Node }).initializer === node;
    case SyntaxKind.DeleteExpression:
      return true;
    case SyntaxKind.PrefixUnaryExpression:
    case SyntaxKind.PostfixUnaryExpression: {
      const { operator } = parent as unknown as { operator: SyntaxKind };
      return operator === SyntaxKind.PlusPlusToken || operator === SyntaxKind.MinusMinusToken;
    }
    default:
      return false;
  }
}

// The property access of which `node` is the object, when it reads or calls a named property directly.
function directRead(node: Node): PropertyAccessExpression | undefined {
  const access = node.parent as PropertyAccessExpression;
  if (access.kind !== SyntaxKind.PropertyAccessExpression || access.expression !== node || access.questionDotToken) return;
  return written(access) ? undefined : access;
}

// The expressions whose type can be that of the global object.
const VALUES = new Set([
  SyntaxKind.Identifier, SyntaxKind.ThisKeyword, SyntaxKind.PropertyAccessExpression, SyntaxKind.ElementAccessExpression,
  SyntaxKind.CallExpression, SyntaxKind.NewExpression, SyntaxKind.ConditionalExpression, SyntaxKind.BinaryExpression,
  SyntaxKind.AwaitExpression, SyntaxKind.YieldExpression, SyntaxKind.AsExpression, SyntaxKind.TypeAssertionExpression,
  SyntaxKind.TaggedTemplateExpression,
]);

const wraps = (kind: SyntaxKind) => kind === SyntaxKind.ParenthesizedExpression || kind === SyntaxKind.AsExpression
  || kind === SyntaxKind.SatisfiesExpression || kind === SyntaxKind.TypeAssertionExpression || kind === SyntaxKind.NonNullExpression;

// The outermost of the parentheses and casts around `node`, which write no JavaScript of their own.
const outermost = new WeakMap<Node, Node>();
const unwrapped = (node: Node): Node => climbed(outermost, node, (at) => wraps(at.parent.kind) ? undefined : at);

// Whether a property of this name of the global object leads neither to `Math` nor to the global object.
const harmless = (name: string, searched: Intrinsic) => name !== searched && !GLOBAL_OBJECTS.has(name) && !OF_OBJECT.has(name);

const isFixed = (node: Node, searched: Intrinsic) => (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral
  || node.kind === SyntaxKind.NumericLiteral) && harmless((node as unknown as { text: string }).text, searched);

/**
 * Whether the global object `value` stays inside the expression: `typeof`, a comparison with `undefined` or `null`,
 * or a fixed harmless name read, called, written, deleted or tested with `in` through it.
 */
function staysInside(value: Node, searched: Intrinsic): boolean {
  const node = unwrapped(value);
  const { parent } = node;
  switch (parent.kind) {
    case SyntaxKind.TypeOfExpression:
      return true;
    case SyntaxKind.PropertyAccessExpression: {
      const { expression, name } = parent as PropertyAccessExpression;
      return expression === node && harmless((name as Identifier).text, searched);
    }
    case SyntaxKind.ElementAccessExpression: {
      const { expression, argumentExpression } = parent as ElementAccessExpression;
      return expression === node && isFixed(argumentExpression, searched);
    }
    case SyntaxKind.BinaryExpression: {
      const { left, right, operatorToken: { kind } } = parent as BinaryExpression;
      if (kind === SyntaxKind.InKeyword) return right === node && isFixed(left, searched);
      if (kind !== SyntaxKind.EqualsEqualsEqualsToken && kind !== SyntaxKind.ExclamationEqualsEqualsToken
        && kind !== SyntaxKind.EqualsEqualsToken && kind !== SyntaxKind.ExclamationEqualsToken) return false;
      const other = left === node ? right : left;
      return other.kind === SyntaxKind.NullKeyword || other.kind === SyntaxKind.Identifier && (other as Identifier).text === 'undefined';
    }
    default:
      return false;
  }
}

// Whether the string is the key by which a property is read or written: of an element access or of a pattern.
function isKey(string: Node): boolean {
  const node = unwrapped(string);
  const { parent } = node;
  if (parent.kind === SyntaxKind.ElementAccessExpression) return (parent as ElementAccessExpression).argumentExpression === node;
  const key = parent.kind === SyntaxKind.ComputedPropertyName ? parent : node;
  const element = key.parent as unknown as { kind: SyntaxKind; propertyName?: Node; name?: Node; parent: Node };
  if (element.kind === SyntaxKind.BindingElement) return element.propertyName === key;
  return element.kind === SyntaxKind.PropertyAssignment && element.name === key && written(element.parent);
}

// Whether `node`, of one of these kinds, is a value: not a name of a declaration or of a property.
function isValue(node: Node): boolean {
  if (!VALUES.has(node.kind)) return false;
  if (node.kind !== SyntaxKind.Identifier) return true;
  const parent = node.parent as unknown as { kind: SyntaxKind; name?: Node; propertyName?: Node; right?: Node };
  if (parent.kind === SyntaxKind.ShorthandPropertyAssignment) return true;
  if (parent.name === node || parent.propertyName === node || parent.right === node && parent.kind === SyntaxKind.QualifiedName) {
    return false;
  }
  return parent.kind !== SyntaxKind.ImportSpecifier && parent.kind !== SyntaxKind.ExportSpecifier;
}

/**
 * Whether a type is that of the global object, or holds it: a union, an intersection, a base or a type argument.
 * With another `name`, whether it is or holds the library type of that name.
 */
export function globalTypes(checker: Checker, isLibrary: IsLibrary, name = 'Window'): (type: Type) => Promise<boolean> {
  // A type is kept as none only after a search that found nothing: it then saw all that each of them leads to.
  const known = new Map<number, boolean>();
  const any = async (types: readonly Type[], seen: Set<number>) => {
    for (const type of types) if (await look(type, seen)) return true;
    return false;
  };
  async function look(type: Type, seen: Set<number>): Promise<boolean> {
    if (due()) await turn();
    count();
    const kept = known.get(type.id);
    if (kept !== undefined) return kept;
    if (seen.has(type.id)) return false;
    seen.add(type.id);
    const symbol = await type.getSymbol();
    if (symbol?.name === 'globalThis' && symbol.declarations.length === 0) return true;
    if (symbol?.name === name) for (const path of pathsOf(symbol)) if (await isLibrary(path)) return true;
    if (type.isUnionType() || type.isIntersectionType()) return any(await type.getTypes(), seen);
    if (await any(await type.getAliasTypeArguments(), seen)) return true;
    if (isTypeReference(type) && await any(await checker.getTypeArguments(type), seen)) return true;
    if (isTypeParameter(type)) {
      const constraint = await checker.getConstraintOfTypeParameter(type);
      return constraint !== undefined && look(constraint, seen);
    }
    return any(await type.getBaseTypes() ?? [], seen);
  }
  return async (type) => {
    let found = known.get(type.id);
    if (found !== undefined) return found;
    const seen = new Set<number>();
    found = await look(type, seen);
    if (found) known.set(type.id, true);
    else for (const id of seen) known.set(id, false);
    return found;
  };
}

// Whether the node, or one above it, is something that the compiler writes no JavaScript for.
const unwritten = new WeakMap<Node, boolean>();
const inUnwritten = (node: Node): boolean => climbed(unwritten, node, (at) => at.kind === SyntaxKind.SourceFile ? false
  : writesNothing(at) ? true : undefined);

/**
 * Whether the JavaScript surely has a binding or a member for `declaration`. The list is short on purpose: an
 * import, an alias, a namespace, an enum and every other declaration leaves the name to the global.
 */
function writesName(declaration: Node, member: boolean): boolean {
  switch (declaration.kind) {
    case SyntaxKind.VariableDeclaration:
    case SyntaxKind.BindingElement:
    case SyntaxKind.Parameter:
    case SyntaxKind.ClassDeclaration:
    case SyntaxKind.ClassExpression:
      return !inUnwritten(declaration);
    case SyntaxKind.FunctionDeclaration:
    case SyntaxKind.FunctionExpression:
      return !inUnwritten(declaration) && (declaration as unknown as { body?: Node }).body !== undefined;
    // What a name after a dot, or the key of an object, can also mean.
    case SyntaxKind.PropertySignature:
    case SyntaxKind.MethodSignature:
    case SyntaxKind.PropertyDeclaration:
    case SyntaxKind.MethodDeclaration:
    case SyntaxKind.PropertyAssignment:
    case SyntaxKind.ShorthandPropertyAssignment:
    case SyntaxKind.GetAccessor:
    case SyntaxKind.SetAccessor:
    case SyntaxKind.EnumMember:
      return member;
    default:
      return false;
  }
}

// A file of a package or a declaration file.
const isDeclarations = (path: string) => path.includes('/node_modules/') || /\.d(\.[^./]+)?\.[cm]?ts$/.test(path);

/** The characters that `commentsIn` has passed over. */
export const commentWork = { read: 0 };

/**
 * The comments of `text`, found in one pass. One that is not closed takes the rest: a pattern that looks for the
 * end from every `/*` reads the text again and again, and no time limit stops it.
 */
export function commentsIn(text: string): string[] {
  const found: string[] = [];
  const scanner = createScanner(false, undefined, text);
  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    const start = scanner.getTokenStart();
    const end = scanner.getTokenEnd();
    commentWork.read += end - start;
    if (kind === SyntaxKind.SingleLineCommentTrivia || kind === SyntaxKind.MultiLineCommentTrivia) {
      found.push(text.slice(start, end));
    }
  }
  return found;
}

/**
 * The first node for which the compiler writes a watched name that no line of the file names: an element, by its
 * factories, or with `emitDecoratorMetadata` the type of a decorated member, which it writes as a value.
 */
async function writtenByCompiler(options: CompilerOptions, searched: Intrinsic, file: SourceFile, nodes: readonly Node[]): Promise<Node | undefined> {
  // What the compiler calls or gives to a factory, from the options and from the comments before the first
  // statement. Only a plain path of names without a watched one is taken to be none of them: the compiler also reads
  // escapes, blanks, comments and tags in other capitals.
  const leading = commentsIn(file.text.slice(0, file.statements[0]?.getStart(file)));
  const pragmas = leading.flatMap((comment) => [...comment.replace(/\*\/$/, '').matchAll(/@jsx(?:frag)?(?![a-z0-9_$])(?:[ \t]+(\S+))?/gi)]
    .map((found) => found[1] ?? ''));
  const names = [options.jsxFactory, options.jsxFragmentFactory, options.reactNamespace].filter((name) => name !== undefined);
  if ([...names, ...pragmas].some((name) => !/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/.test(name)
    || name.split('.').some((part) => WATCHED.has(part)))) {
    const element = nodes.find(({ kind }) => kind === SyntaxKind.JsxElement || kind === SyntaxKind.JsxSelfClosingElement
      || kind === SyntaxKind.JsxFragment);
    if (element) return element;
  }
  const decorator = options.emitDecoratorMetadata ? nodes.find(({ kind }) => kind === SyntaxKind.Decorator) : undefined;
  // For a decorated member of the type `number` or of an object type the compiler writes `Number` or `Object`, which
  // no type of the file names.
  if (!decorator || searched !== 'Math') return decorator;
  const [found] = await nodesOf(file, (node) => node.kind === SyntaxKind.Identifier && WATCHED.has((node as Identifier).text)
    && (node.parent.kind === SyntaxKind.TypeReference || node.parent.kind === SyntaxKind.QualifiedName));
  return found;
}

export interface Search {
  options: CompilerOptions;
  checker: Checker;
  isLibrary: IsLibrary;
  isGlobalType: (type: Type) => Promise<boolean>;
  /** The global that is searched for. */
  name: Intrinsic;
  /** Set to the first value read by a computed key of unknown value that goes where the search does not follow. */
  unfollowed?: Node;
  /** The symbols that some searched file declares without JavaScript. */
  declared: ReadonlySet<number>;
}

// What has been decided for the symbols and types of a search, for all its files.
const answered = new WeakMap<Search, {
  built: Map<string, boolean>;
  harmless: Map<number, boolean>;
  isMathType: (type: Type) => Promise<boolean>;
}>();
// What gives `this` a value of its own.
// The helpers that the compiler writes at the top of a CommonJS file, each as
// `var NAME = (this && this.NAME) || ...`.
const EMITTED_HELPERS = new Set([
  '__addDisposableResource', '__assign', '__asyncDelegator', '__asyncGenerator', '__asyncValues', '__await', '__awaiter',
  '__classPrivateFieldGet', '__classPrivateFieldIn', '__classPrivateFieldSet', '__createBinding', '__decorate', '__disposeResources',
  '__esDecorate', '__exportStar', '__extends', '__generator', '__importDefault', '__importStar', '__makeTemplateObject', '__metadata',
  '__param', '__propKey', '__read', '__rest', '__rewriteRelativeImportExtension', '__runInitializers', '__setFunctionName',
  '__setModuleDefault', '__spread', '__spreadArray', '__values',
]);

// Whether `this` is one of the two in such a line, which only reads the helper of that name.
function readsEmittedHelper(node: Node): boolean {
  const named = (access: Node): string | undefined => {
    if (access.kind !== SyntaxKind.PropertyAccessExpression) return undefined;
    const { expression, name } = access as PropertyAccessExpression;
    return expression.kind === SyntaxKind.ThisKeyword && name.kind === SyntaxKind.Identifier ? (name as Identifier).text : undefined;
  };
  const both = (named(node.parent) === undefined ? node.parent : node.parent.parent) as BinaryExpression;
  if (both.kind !== SyntaxKind.BinaryExpression || both.operatorToken.kind !== SyntaxKind.AmpersandAmpersandToken
    || both.left.kind !== SyntaxKind.ThisKeyword) return false;
  const helper = named(both.right);
  const brackets = both.parent;
  const either = brackets.parent as BinaryExpression;
  if (helper === undefined || !EMITTED_HELPERS.has(helper) || brackets.kind !== SyntaxKind.ParenthesizedExpression
    || either.kind !== SyntaxKind.BinaryExpression || either.operatorToken.kind !== SyntaxKind.BarBarToken || either.left !== brackets) return false;
  const declaration = either.parent as unknown as { kind: SyntaxKind; name?: Node };
  return declaration.kind === SyntaxKind.VariableDeclaration && (declaration.name as Identifier).text === helper;
}

// Whether `node` is part of a helper that the compiler wrote: the declaration in the form that readsEmittedHelper
// takes, with whatever stands after its `||`.
function inEmittedHelper(node: Node): boolean {
  for (let at: Node | undefined = node; at && at.kind !== SyntaxKind.SourceFile; at = at.parent) {
    if (at.kind !== SyntaxKind.VariableDeclaration) continue;
    const { initializer } = at as unknown as { initializer?: BinaryExpression };
    if (initializer?.kind !== SyntaxKind.BinaryExpression || initializer.left.kind !== SyntaxKind.ParenthesizedExpression) continue;
    const { expression } = initializer.left as unknown as { expression: BinaryExpression };
    if (expression.kind === SyntaxKind.BinaryExpression && expression.left.kind === SyntaxKind.ThisKeyword
      && readsEmittedHelper(expression.left)) return true;
  }
  return false;
}

const OWN_THIS = new Set([
  SyntaxKind.FunctionDeclaration, SyntaxKind.FunctionExpression, SyntaxKind.ClassDeclaration, SyntaxKind.ClassExpression,
  SyntaxKind.MethodDeclaration, SyntaxKind.Constructor, SyntaxKind.GetAccessor, SyntaxKind.SetAccessor,
]);

// Whether `node` reads a property `constructor`, by which `(0).constructor` is `Number` and `({}).constructor` is
// `Object`, whatever the project declares for it.
function readsConstructor(node: Node): boolean {
  if (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral) {
    return (node as unknown as { text: string }).text === 'constructor' && isKey(node);
  }
  if (node.kind !== SyntaxKind.Identifier || (node as Identifier).text !== 'constructor') return false;
  const parent = node.parent;
  if (parent.kind === SyntaxKind.PropertyAccessExpression) return (parent as PropertyAccessExpression).name === node;
  if (parent.kind === SyntaxKind.BindingElement) {
    return parent.parent.kind === SyntaxKind.ObjectBindingPattern
      && ((parent as BindingElement).propertyName ?? (parent as BindingElement).name) === node;
  }
  // A key of an assignment pattern reads; a key of an object that is built does not.
  return (parent.kind === SyntaxKind.PropertyAssignment || parent.kind === SyntaxKind.ShorthandPropertyAssignment)
    && (parent as PropertyAssignment).name === node && written(parent.parent);
}

// The keys through which any object gives a built-in: `({})["constructor"]` is `Object`.
const LEADING_KEYS = new Set(['constructor', '__proto__']);

// The calls that write members of their first argument.
const WRITING_CALLS = new Set(['assign', 'defineProperty', 'defineProperties', 'set', 'setPrototypeOf', 'deleteProperty']);

const ASSIGNED = (kind: SyntaxKind) => kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment;

// Whether a key of this type can only be a name that leads to no built-in: a number, a symbol, or one of some
// strings that do not.
async function fixedKey(type: Type): Promise<boolean> {
  if (isUnionType(type)) {
    for (const part of await type.getTypes()) if (!await fixedKey(part)) return false;
    return true;
  }
  if (type.flags & (TypeFlags.NumberLike | TypeFlags.ESSymbolLike)) return true;
  return !!(type.flags & TypeFlags.StringLiteral) && !LEADING_KEYS.has(String((type as unknown as { value: string }).value));
}

// The methods of `Reflect` that give what a key names.
const REFLECT_READS = new Set(['get', 'getOwnPropertyDescriptor']);

// Where the value of its operand or condition goes no further.
const CONSUMING = new Set([
  SyntaxKind.TypeOfExpression, SyntaxKind.VoidExpression, SyntaxKind.PrefixUnaryExpression, SyntaxKind.PostfixUnaryExpression,
  SyntaxKind.DeleteExpression, SyntaxKind.TemplateSpan, SyntaxKind.ExpressionStatement, SyntaxKind.IfStatement,
  SyntaxKind.WhileStatement, SyntaxKind.DoStatement, SyntaxKind.ForStatement, SyntaxKind.SwitchStatement,
  SyntaxKind.CaseClause, SyntaxKind.ElementAccessExpression, SyntaxKind.ComputedPropertyName,
]);

/**
 * What reaches a built-in through a computed key whose value is not known to be harmless. What is read by such a key
 * can be the built-in itself, whatever its type says. It is followed into the variables that take it. `write` is the
 * first write of a member of it, or the first call that can write one. `escape` is the first such value that goes
 * where it is not followed: into a member of an object, out of a function, to a function, or out of the file.
 */
async function writtenThroughKeys(
  checker: Checker, nodes: readonly Node[], members: ReadonlySet<string>,
): Promise<{ write?: Node; escape?: Node }> {
  // The type of a key as it is before the casts around it.
  const keyType = async (key: Node) => {
    let at = key;
    while (at.kind === SyntaxKind.ParenthesizedExpression || at.kind === SyntaxKind.AsExpression
      || at.kind === SyntaxKind.TypeAssertionExpression || at.kind === SyntaxKind.NonNullExpression) {
      at = (at as unknown as { expression: Node }).expression;
    }
    return checker.getTypeAtLocation(at);
  };
  const harmless = async (key: Node) => {
    const type = await keyType(key);
    return !!type && await fixedKey(type);
  };
  let escape: Node | undefined;
  const open: Node[] = [];
  for (const node of nodes) {
    if (node.kind === SyntaxKind.ElementAccessExpression) {
      if (due()) await turn();
      count();
      if (await harmless((node as ElementAccessExpression).argumentExpression)) continue;
      // The compiler's own helpers copy members under keys that they are given. What has their form is not judged.
      if (inEmittedHelper(node)) escape ??= node;
      else open.push(node);
    } else if (node.kind === SyntaxKind.Identifier && (node as Identifier).text === 'Reflect') {
      const parent = node.parent as unknown as { kind: SyntaxKind; expression?: Node; name?: Identifier; parent: Node };
      // `Reflect` under another name, or taken apart.
      if (parent.kind !== SyntaxKind.PropertyAccessExpression || parent.expression !== node) escape ??= node;
      else if (REFLECT_READS.has(parent.name!.text)) {
        const call = parent.parent as unknown as { kind: SyntaxKind; arguments?: readonly Node[] };
        if (call.kind !== SyntaxKind.CallExpression) escape ??= node;
        else if (!call.arguments?.[1] || !await harmless(call.arguments[1])) open.push(parent.parent);
      }
    }
  }
  if (open.length === 0) return { escape };

  // The names that are bound to what was read, by their symbol.
  const taken = new Set<number>();
  const names = nodes.filter((node): node is Identifier => node.kind === SyntaxKind.Identifier);
  const symbols = await checker.getSymbolAtLocation(names);
  const symbolOf = new Map<Node, number>(names.flatMap((name, i) => (symbols[i] ? [[name, symbols[i]!.id] as const] : [])));
  const todo: Node[] = [...open];
  const follow = (target: Node) => {
    // A name, or each name of a pattern.
    const parts: Node[] = [target];
    for (let part = parts.pop(); part; part = parts.pop()) {
      // What is stored in a member of an object is not followed.
      if (part.kind === SyntaxKind.PropertyAccessExpression || part.kind === SyntaxKind.ElementAccessExpression) {
        escape ??= part;
        continue;
      }
      if (part.kind !== SyntaxKind.Identifier) {
        part.forEachChild((child) => { parts.push(child); });
        continue;
      }
      const symbol = symbolOf.get(part);
      if (symbol === undefined || taken.has(symbol)) continue;
      taken.add(symbol);
      todo.push(...names.filter((name) => symbolOf.get(name) === symbol && name !== part));
    }
  };
  // Whether the member that the access names can be one of the built-in.
  const named = async (access: Node): Promise<boolean> => {
    if (access.kind === SyntaxKind.PropertyAccessExpression) return members.has(((access as PropertyAccessExpression).name as Identifier).text);
    const type = await keyType((access as ElementAccessExpression).argumentExpression);
    if (!type || !await fixedKey(type)) return true;
    return !!(type.flags & TypeFlags.StringLiteral) && members.has(String((type as unknown as { value: string }).value));
  };
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (due()) await turn();
    count();
    let value = unwrapped(node);
    let member: Node | undefined;
    // Down the members of what was read.
    for (;;) {
      const parent = value.parent as unknown as { kind: SyntaxKind; expression?: Node };
      if ((parent.kind !== SyntaxKind.PropertyAccessExpression && parent.kind !== SyntaxKind.ElementAccessExpression)
        || parent.expression !== value) break;
      member = value.parent;
      value = unwrapped(member);
    }
    const parent = value.parent;
    switch (parent.kind) {
      case SyntaxKind.BinaryExpression: {
        const { left, right, operatorToken: { kind } } = parent as BinaryExpression;
        const either = kind === SyntaxKind.BarBarToken || kind === SyntaxKind.AmpersandAmpersandToken
          || kind === SyntaxKind.QuestionQuestionToken || kind === SyntaxKind.CommaToken;
        if (ASSIGNED(kind)) {
          if (value === left) {
            if (member && await named(member)) return { write: parent };
          } else if (value === right && (kind === SyntaxKind.EqualsToken || kind === SyntaxKind.BarBarEqualsToken
            || kind === SyntaxKind.AmpersandAmpersandEqualsToken || kind === SyntaxKind.QuestionQuestionEqualsToken)) {
            follow(left);
          }
        } else if (either) {
          todo.push(parent);
        }
        break;
      }
      case SyntaxKind.ConditionalExpression:
        if ((parent as unknown as { condition: Node }).condition !== value) todo.push(parent);
        break;
      case SyntaxKind.DeleteExpression:
      case SyntaxKind.PostfixUnaryExpression:
        if (member && await named(member)) return { write: parent };
        break;
      case SyntaxKind.PrefixUnaryExpression: {
        const { operator } = parent as PrefixUnaryExpression;
        if (member && (operator === SyntaxKind.PlusPlusToken || operator === SyntaxKind.MinusMinusToken) && await named(member)) {
          return { write: parent };
        }
        break;
      }
      case SyntaxKind.VariableDeclaration: {
        const { name, initializer } = parent as unknown as { name: Node; initializer?: Node };
        if (initializer !== value) break;
        const statement = parent.parent.parent;
        if (statement.kind === SyntaxKind.VariableStatement
          && modifiersOf(statement as Statement).some((one) => one.kind === SyntaxKind.ExportKeyword)) escape ??= node;
        follow(name);
        break;
      }
      case SyntaxKind.CallExpression:
      case SyntaxKind.NewExpression: {
        const call = parent as unknown as { expression: Node; arguments?: readonly Node[] };
        const at = [...call.arguments ?? []].indexOf(value);
        if (at < 0) {
          // What a method of the value gives can be the value again, as of valueOf().
          if (member) todo.push(parent);
          break;
        }
        const callee = call.expression;
        if (at === 0 && callee.kind === SyntaxKind.PropertyAccessExpression
          && WRITING_CALLS.has(((callee as PropertyAccessExpression).name as Identifier).text)) return { write: parent };
        // Handed to code that takes anything: what it writes is not typed.
        const type = await checker.getTypeAtLocation(value);
        const given = await checker.getContextualType(value as Expression);
        if (!type || type.flags & (TypeFlags.Any | TypeFlags.Unknown) || (given && given.flags & (TypeFlags.Any | TypeFlags.Unknown))) {
          return { write: parent };
        }
        escape ??= node;
        break;
      }
      default:
        if (!CONSUMING.has(parent.kind)) escape ??= node;
    }
  }
  return { escape };
}

/**
 * The first place in `file` that can change `Math` (or, by `search.name`, `Number` or `Object`) or give the global object to other code. `this` at the top of a
 * file without imports and exports is the global object where the file runs as a script.
 */
export async function mathChangeIn(search: Search, file: SourceFile): Promise<Node | undefined> {
  const { checker, isLibrary, isGlobalType, declared, options, name: searched } = search;
  let answers = answered.get(search);
  if (!answers) answered.set(search, answers = { built: new Map(), harmless: new Map(), isMathType: globalTypes(checker, isLibrary, TYPE_OF[searched]) });
  const { isMathType } = answers;
  const nodes = await readNodes(file);
  const script = !file.statements.some((statement) => statement.kind === SyntaxKind.ImportDeclaration
    || statement.kind === SyntaxKind.ExportDeclaration || statement.kind === SyntaxKind.ExportAssignment
    || modifiersOf(statement).some(({ kind }) => kind === SyntaxKind.ExportKeyword));
  // `this` that no function or class gives its own value.
  const atTop = new WeakMap<Node, boolean>();
  const topThis = (node: Node) => climbed(atTop, node.parent, (at) => at.kind === SyntaxKind.SourceFile ? true
    : OWN_THIS.has(at.kind) ? false : undefined);
  const values = nodes.filter(isValue);
  const types = new Map<Node, Type>();
  for (const [i, type] of (values.length > 0 ? await checker.getTypeAtLocation(values) : []).entries()) types.set(values[i]!, type);
  const holdsGlobal = async (node: Node) => {
    const type = types.get(node);
    return type !== undefined && isGlobalType(type);
  };

  const unnamed = await writtenByCompiler(options, searched, file, nodes);
  if (unnamed) return unnamed;
  const computed = await writtenThroughKeys(checker, nodes, MEMBERS_OF[searched]);
  if (computed.write) return computed.write;
  // No key of an object leads to `Math`.
  if (searched !== 'Math') search.unfollowed ??= computed.escape;

  // A declaration of the project itself, which the JavaScript has: not one of a library or of a package, and one
  // that surely writes the name, for a bare name in this file.
  const bound = async (symbol: Symbol, member: boolean): Promise<boolean> => {
    for (const handle of symbol.declarations) {
      if (due()) await turn();
      count();
      const declaration = await handle.resolve();
      if (!declaration) continue;
      // `export { x }` binds nothing of its own: it is as what it names.
      if (declaration.kind === SyntaxKind.ExportSpecifier) return own(await checker.getAliasedSymbol(symbol), member);
      if ((member || handle.path === file.path) && writesName(declaration, member)) return true;
    }
    return false;
  };
  const own = async (symbol: Symbol | undefined, member: boolean): Promise<boolean> => {
    if (!symbol || symbol.declarations.length === 0 || declared.has(symbol.id)) return false;
    for (const path of pathsOf(symbol)) if (isDeclarations(path) || await isLibrary(path)) return false;
    return bound(symbol, member);
  };
  // The symbols of the name. `{ Math }` names a property, and its value is the variable behind it.
  const meant = async (node: Node) => {
    const symbol = await checker.getSymbolAtLocation(node);
    if (node.parent.kind !== SyntaxKind.ShorthandPropertyAssignment || (node.parent as ShorthandPropertyAssignment).name !== node) {
      return [symbol];
    }
    return [symbol, await checker.getShorthandAssignmentValueSymbol(node.parent)];
  };
  // `member` says that the name is read from an object, which another file can have built.
  const isOwn = async (node: Node, member = (node.parent as PropertyAccessExpression).name === node) => {
    const [symbol, value] = await meant(node);
    // Of a shorthand, the first is the property and the second the variable that it reads.
    if (!await own(symbol, member || node.parent.kind === SyntaxKind.ShorthandPropertyAssignment)) return false;
    if (node.parent.kind === SyntaxKind.ShorthandPropertyAssignment && !await own(value, false)) return false;
    // In an assignment pattern a key reads a property of the value, whatever the pattern declares by its form.
    const { kind, parent } = node.parent;
    return !((kind === SyntaxKind.PropertyAssignment || kind === SyntaxKind.ShorthandPropertyAssignment)
      && (node.parent as PropertyAssignment).name === node && written(parent));
  };

  // Whether the value is one that the project itself builds, or an imported namespace or package object. Only of
  // such a value may a property `Math` be named: the type of any other, such as `this` in a function or the target
  // of an event, does not say whether it is the global object.
  const built = async (expression: Node, depth = 0): Promise<boolean> => {
    if (due()) await turn();
    count();
    if (depth > 16) return false;
    while (wraps(expression.kind)) expression = (expression as unknown as { expression: Node }).expression;
    switch (expression.kind) {
      case SyntaxKind.ObjectLiteralExpression:
      case SyntaxKind.ClassExpression:
        return true;
      case SyntaxKind.NewExpression: {
        const made = (expression as unknown as { expression: Node }).expression;
        return made.kind === SyntaxKind.Identifier && built(made, depth + 1);
      }
      case SyntaxKind.PropertyAccessExpression: {
        const { expression: receiver, name } = expression as PropertyAccessExpression;
        return await built(receiver, depth + 1) && builtSymbol(await checker.getSymbolAtLocation(name), depth);
      }
      case SyntaxKind.Identifier:
        return builtSymbol(await checker.getSymbolAtLocation(expression), depth);
      default:
        return false;
    }
  };
  const builtSymbol = async (symbol: Symbol | undefined, depth: number): Promise<boolean> => {
    if (symbol && symbol.flags & SymbolFlags.Alias) {
      symbol = await checker.getAliasedSymbol(symbol);
      if (pathsOf(symbol).some((path) => path.includes('/node_modules/'))) return true;
    }
    if (!symbol || symbol.declarations.length === 0 || declared.has(symbol.id)) return false;
    // The answer depends only on the symbol and on the depth that is left, so each pair is decided once.
    const key = `${symbol.id} ${depth}`;
    let found = answers.built.get(key);
    if (found === undefined) answers.built.set(key, found = await builtDeclarations(symbol, depth));
    return found;
  };
  const builtDeclarations = async (symbol: Symbol, depth: number): Promise<boolean> => {
    for (const handle of symbol.declarations) {
      const declaration = await handle.resolve();
      if (!declaration) return false;
      const { initializer } = declaration as unknown as { initializer?: Node };
      switch (declaration.kind) {
        case SyntaxKind.SourceFile:
        case SyntaxKind.ClassDeclaration:
        case SyntaxKind.EnumDeclaration:
        case SyntaxKind.ModuleDeclaration:
          if (declaredOnly(declaration)) return false;
          break;
        // A `let` can get any value later.
        case SyntaxKind.VariableDeclaration:
          if (!(declaration.parent.flags & NodeFlags.Const) || !initializer || !await built(initializer, depth + 1)) return false;
          break;
        case SyntaxKind.PropertyAssignment:
        case SyntaxKind.PropertyDeclaration:
          if (!initializer || !await built(initializer, depth + 1)) return false;
          break;
        default:
          return false;
      }
    }
    return true;
  };

  // Whether the type says what it is, and that is neither the global object nor `Math`.
  const harmlessType = async (type: Type | undefined): Promise<boolean> => {
    if (!type || type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return false;
    let found = answers.harmless.get(type.id);
    if (found === undefined) answers.harmless.set(type.id, found = await harmlessParts(type));
    return found;
  };
  const harmlessParts = async (type: Type): Promise<boolean> => {
    if (due()) await turn();
    count();
    if (isTypeParameter(type)) return harmlessType(await checker.getConstraintOfTypeParameter(type));
    if (isIndexedAccessType(type) || isConditionalType(type) || isSubstitutionType(type)) return false;
    if (type.isUnionType() || type.isIntersectionType()) {
      for (const member of await type.getTypes()) if (!await harmlessType(member)) return false;
      return true;
    }
    return !await isGlobalType(type) && !await isMathType(type);
  };
  const declaredType = async (symbol: Symbol | undefined) => symbol && checker.getTypeOfSymbol(symbol);
  // Whether the name of the global object `node` is that of a property of another object, read by an access or by
  // a pattern, whose declared type leads neither to the global object nor to `Math`.
  const readsOtherProperty = async (node: Identifier): Promise<boolean> => {
    const { parent } = node;
    if (parent.kind === SyntaxKind.PropertyAccessExpression && (parent as PropertyAccessExpression).name === node) {
      if (!await harmlessType(await checker.getTypeAtLocation((parent as PropertyAccessExpression).expression))) return false;
      const symbol = await checker.getSymbolAtLocation(node);
      return await harmlessType(await checker.getTypeAtLocation(parent))
        && (!symbol || await harmlessType(await declaredType(symbol)));
    }
    const element = parent as BindingElement;
    if (element.kind === SyntaxKind.BindingElement && element.parent.kind === SyntaxKind.ObjectBindingPattern
      && (element.propertyName ?? element.name) === node) {
      const receiver = await checker.getTypeAtLocation(element.parent);
      if (!await harmlessType(receiver)) return false;
      const symbol = await receiver!.getProperty(node.text);
      return await harmlessType(await checker.getTypeAtLocation(element.name!))
        && (!symbol || await harmlessType(await declaredType(symbol)));
    }
    // An assignment pattern says what it reads only where its value stands beside it.
    const property = parent as PropertyAssignment;
    if ((property.kind !== SyntaxKind.PropertyAssignment && property.kind !== SyntaxKind.ShorthandPropertyAssignment)
      || property.name !== node) return false;
    const assignment = property.parent.parent as BinaryExpression;
    if (assignment.kind !== SyntaxKind.BinaryExpression || assignment.left !== property.parent
      || assignment.operatorToken.kind !== SyntaxKind.EqualsToken) return false;
    const receiver = await checker.getTypeAtLocation(assignment.right);
    if (!await harmlessType(receiver)) return false;
    return harmlessType(await declaredType(await receiver!.getProperty(node.text)));
  };

  for (const node of nodes) {
    if (due()) await turn();
    count();
    if (node.kind === SyntaxKind.ThisKeyword && readsEmittedHelper(node)) continue;
    // A value that has the type of the global object, whatever its name is.
    if (isValue(node) && await holdsGlobal(node) && !staysInside(node, searched)) return node;
    if (node.kind === SyntaxKind.ThisKeyword && script && topThis(node) && !staysInside(node, searched)) return node;
    if (searched !== 'Math' && readsConstructor(node)) return node;
    const { parent } = node;
    // A computed key of a pattern reads a property that nothing tells.
    if (node.kind === SyntaxKind.ComputedPropertyName && (parent.parent.kind === SyntaxKind.ObjectBindingPattern
      || parent.kind === SyntaxKind.PropertyAssignment && written(parent.parent))) {
      const { kind } = (node as ComputedPropertyName).expression;
      if (kind !== SyntaxKind.StringLiteral && kind !== SyntaxKind.NumericLiteral) return node;
    }
    // The string is refused only as the key of an access on something that is not known to declare it.
    if (node.kind === SyntaxKind.StringLiteral || node.kind === SyntaxKind.NoSubstitutionTemplateLiteral) {
      // A pattern declares its own key, so only the symbol of an element access says what is read.
      if ((node as unknown as { text: string }).text === searched && isKey(node)) {
        const access = unwrapped(node).parent as ElementAccessExpression;
        if (access.kind !== SyntaxKind.ElementAccessExpression || !await own(await checker.getSymbolAtLocation(node), true)
          || !await built(access.expression)) return node;
      }
      continue;
    }
    if (node.kind !== SyntaxKind.Identifier) continue;
    const { text } = node as Identifier;
    if (text !== searched && !GLOBAL_OBJECTS.has(text)) continue;
    // The name of an attribute is a key of the properties that the element gets.
    const named = parent.kind === SyntaxKind.JsxNamespacedName ? parent : node;
    if (named.parent.kind === SyntaxKind.JsxAttribute && (named.parent as unknown as { name: Node }).name === named) continue;
    // The names of an import change nothing; each use of what it binds is judged where it stands.
    if (parent.kind === SyntaxKind.ImportSpecifier || parent.kind === SyntaxKind.ImportClause
      || parent.kind === SyntaxKind.NamespaceImport) continue;
    const binding = parent.kind === SyntaxKind.BindingElement && parent.parent.kind === SyntaxKind.ObjectBindingPattern
      && ((parent as BindingElement).propertyName ?? (parent as BindingElement).name) === node;
    if (text === searched) {
      // The key of a pattern reads a property that no symbol tells.
      if (binding) return node;
      if (await isOwn(node)) {
        const access = parent as PropertyAccessExpression;
        if (access.kind === SyntaxKind.PropertyAccessExpression && access.name === node && !await built(access.expression)) {
          return node;
        }
        continue;
      }
      // `Number(x)` and `new Number(x)` change nothing. `Object(x)` can return `x` itself.
      const caller = unwrapped(node).parent as unknown as { kind: SyntaxKind; expression?: Node };
      if (searched === 'Number' && caller.expression === unwrapped(node)
        && (caller.kind === SyntaxKind.CallExpression || caller.kind === SyntaxKind.NewExpression)) continue;
      // The global as a value: only the object of a direct read or call of a member that the library declares.
      const access = isValue(node) && parent.kind !== SyntaxKind.ShorthandPropertyAssignment ? directRead(node) : undefined;
      if (!access || !MEMBERS_OF[searched].has((access.name as Identifier).text)) return node;
      const symbol = await checker.getSymbolAtLocation(node);
      if (symbol && symbol.name !== searched) return node;
      continue;
    }
    if (await isOwn(node) && !binding) continue;
    if (GLOBAL_OBJECTS.has(text) && await readsOtherProperty(node as Identifier)) continue;
    // The name stands for the object itself, or names the property that the access before it reads.
    const value = parent.kind === SyntaxKind.PropertyAccessExpression && (parent as PropertyAccessExpression).name === node ? parent : node;
    if (parent.kind === SyntaxKind.ShorthandPropertyAssignment || !staysInside(value, searched)) return node;
  }
  return;
}
