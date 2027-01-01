// A proof is of the body in a function declaration. This check refuses a function when the code of its file
// can give a caller another function under its name. Another file cannot: the names of a module are private,
// and an import cannot be assigned. A file that runs as a script has no such names.
import { SymbolFlags, type Checker, type Symbol } from 'typescript/async';
import {
  NodeFlags, SyntaxKind, type ArrayLiteralExpression, type AsExpression, type BinaryExpression, type BindingElement,
  type BindingPattern, type Block, type CallExpression, type CaseBlock, type CatchClause, type ExportDeclaration,
  type ExportSpecifier, type ForInStatement, type ForOfStatement, type FunctionDeclaration, type Identifier,
  type ModuleDeclaration, type NamedExports, type NamespaceExport, type Node, type ObjectLiteralExpression, type PostfixUnaryExpression,
  type PrefixUnaryExpression, type PropertyAssignment, type ShorthandPropertyAssignment, type SourceFile,
  type SpreadElement, type StringLiteral, type VariableDeclarationList, type VariableStatement,
} from 'typescript/ast';
import { nameOf, statementOf, type FunctionNode } from './functions.ts';
import type { ProjectTarget } from './project.ts';

export interface Replacement {
  message: string;
  /** UTF-16 offsets in the file of the function. */
  range: { start: number; end: number };
}

// What a file holds that can replace one of its functions. Read once for all functions of the file.
interface FileFacts {
  /** The names that an assignment writes, also inside patterns. */
  writes: Map<string, Identifier[]>;
  /** The first direct call of `eval`. */
  directEval: Node | undefined;
  /** By the exported name: what a message points at. */
  exported: Map<string, Node>;
  /** The first `export * from`. */
  star: Node | undefined;
  /** Each `export * from` that the JavaScript has. */
  stars: ExportDeclaration[];
}

// What is around an expression and leaves the value, or the variable that is written, as it is: all that the
// compiler removes when it writes JavaScript, and brackets.
function bare(node: Node): Node {
  for (;;) {
    switch (node.kind) {
      case SyntaxKind.ParenthesizedExpression:
      case SyntaxKind.AsExpression:
      case SyntaxKind.SatisfiesExpression:
      case SyntaxKind.TypeAssertionExpression:
      case SyntaxKind.NonNullExpression:
      // `f<T>` without a call.
      case SyntaxKind.ExpressionWithTypeArguments:
        node = (node as AsExpression).expression;
        break;
      default:
        return node;
    }
  }
}

// The names that an assignment to `target` writes, also inside patterns. Without recursion, as patterns and
// brackets nest freely.
function writtenBy(target: Node, add: (name: Identifier) => void): void {
  const todo = [target];
  for (let next = todo.pop(); next; next = todo.pop()) {
    const node = bare(next);
    switch (node.kind) {
      case SyntaxKind.Identifier:
        add(node as Identifier);
        break;
      case SyntaxKind.ArrayLiteralExpression:
        for (const element of (node as ArrayLiteralExpression).elements) todo.push(element);
        break;
      case SyntaxKind.ObjectLiteralExpression:
        for (const member of (node as ObjectLiteralExpression).properties) {
          if (member.kind === SyntaxKind.ShorthandPropertyAssignment) {
            add((member as ShorthandPropertyAssignment).name as Identifier);
          } else if (member.kind === SyntaxKind.PropertyAssignment) todo.push((member as PropertyAssignment).initializer);
          else todo.push((member as unknown as SpreadElement).expression);
        }
        break;
      case SyntaxKind.SpreadElement:
        todo.push((node as SpreadElement).expression);
        break;
      // An element of a pattern with a default value.
      case SyntaxKind.BinaryExpression:
        if ((node as BinaryExpression).operatorToken.kind === SyntaxKind.EqualsToken) todo.push((node as BinaryExpression).left);
        break;
    }
  }
}

// An assigned name writes the function unless a declaration around it that the compiler writes into the
// JavaScript binds the name. The compiler's symbols do not say that: `declare let g` has a symbol of its own,
// and the assignment below it reaches the function. Where the answer takes more than the syntax, the name
// counts as not bound: imports, namespaces, the name of a class expression and members of a merged block.
const hasModifier = (node: Node, kind: SyntaxKind) => (node as FunctionDeclaration).modifiers?.some((one) => one.kind === kind);

const isDeclared = (node: Node) => hasModifier(node, SyntaxKind.DeclareKeyword);

// The names of a declaration or a parameter, also those in a pattern.
function namesIn(declaration: Node | undefined, names: Set<string>): void {
  const todo = [(declaration as FunctionDeclaration | undefined)?.name as Node | undefined];
  while (todo.length > 0) {
    const node = todo.pop();
    if (node?.kind === SyntaxKind.Identifier) names.add((node as Identifier).text);
    else if (node?.kind === SyntaxKind.ObjectBindingPattern || node?.kind === SyntaxKind.ArrayBindingPattern) {
      for (const element of (node as BindingPattern).elements) todo.push((element as BindingElement).name);
    }
  }
}

// What the statements of one block or `switch` bind in it.
function lexical(statements: Iterable<Node>, names: Set<string>): void {
  for (const statement of statements) {
    if (isDeclared(statement)) continue;
    if (statement.kind === SyntaxKind.VariableStatement) {
      for (const declaration of (statement as VariableStatement).declarationList.declarations) namesIn(declaration, names);
    } else if (statement.kind === SyntaxKind.ClassDeclaration || (statement.kind === SyntaxKind.FunctionDeclaration &&
      (statement as FunctionDeclaration).body) || (statement.kind === SyntaxKind.EnumDeclaration &&
      !hasModifier(statement, SyntaxKind.ConstKeyword))) {
      namesIn(statement, names);
    }
  }
}

// The node kinds that have parameters and a body of their own.
const FUNCTIONS = new Set<SyntaxKind>([
  SyntaxKind.FunctionDeclaration, SyntaxKind.FunctionExpression, SyntaxKind.ArrowFunction, SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor, SyntaxKind.GetAccessor, SyntaxKind.SetAccessor,
]);

// What `var` binds in the whole body of a function, a static block or a namespace.
function hoisted(body: Node, names: Set<string>): void {
  const todo = [body];
  for (let node = todo.pop(); node; node = todo.pop()) {
    if (node.kind === SyntaxKind.VariableDeclarationList && !((node as VariableDeclarationList).flags & NodeFlags.BlockScoped)) {
      if (!isDeclared(node.parent)) for (const declaration of (node as VariableDeclarationList).declarations) namesIn(declaration, names);
    }
    node.forEachChild((child) => {
      if (!FUNCTIONS.has(child.kind) && child.kind !== SyntaxKind.ModuleBlock &&
        child.kind !== SyntaxKind.ClassStaticBlockDeclaration) todo.push(child);
    });
  }
}

// What `scope` binds for its child `from`.
function boundBy(scope: Node, from: Node): Set<string> {
  const names = new Set<string>();
  const parent = scope.parent;
  switch (scope.kind) {
    case SyntaxKind.Block:
    case SyntaxKind.ModuleBlock: {
      lexical((scope as Block).statements, names);
      // The body of a function, a static block or a namespace.
      if (scope.kind === SyntaxKind.ModuleBlock || parent.kind === SyntaxKind.ClassStaticBlockDeclaration ||
        FUNCTIONS.has(parent.kind)) hoisted(scope, names);
      break;
    }
    case SyntaxKind.CaseBlock:
      for (const clause of (scope as CaseBlock).clauses) lexical(clause.statements, names);
      break;
    case SyntaxKind.ForStatement:
    case SyntaxKind.ForInStatement:
    case SyntaxKind.ForOfStatement: {
      const { initializer } = scope as ForOfStatement;
      if (initializer?.kind === SyntaxKind.VariableDeclarationList) {
        for (const declaration of (initializer as VariableDeclarationList).declarations) namesIn(declaration, names);
      }
      break;
    }
    case SyntaxKind.CatchClause:
      namesIn((scope as CatchClause).variableDeclaration, names);
      break;
    default: {
      if (!FUNCTIONS.has(scope.kind)) break;
      const { parameters, body } = scope as FunctionDeclaration;
      // Not for a computed name of a method, which is outside its parameters.
      if (from !== body && from.kind !== SyntaxKind.Parameter) break;
      for (const parameter of parameters) namesIn(parameter, names);
      if (scope.kind === SyntaxKind.FunctionExpression) namesIn(scope, names);
      break;
    }
  }
  return names;
}

// Each scope is read once.
const bound = new WeakMap<Node, Set<string>>();

function reachesTopLevel(name: Identifier): boolean {
  // Below the file itself the name is the function: a second declaration of it there is a type error.
  for (let from: Node = name, scope = name.parent; scope.kind !== SyntaxKind.SourceFile; from = scope, scope = scope.parent) {
    // The compiler writes a decorator behind its class: nothing of the class and of its members is around it.
    if (scope.kind === SyntaxKind.Decorator) {
      while (scope.kind !== SyntaxKind.ClassDeclaration && scope.kind !== SyntaxKind.ClassExpression) scope = scope.parent;
      continue;
    }
    // A function binds its parameters for them and for its body only, so its answer depends on the child.
    let names = FUNCTIONS.has(scope.kind) ? undefined : bound.get(scope);
    if (!names) bound.set(scope, names = boundBy(scope, from));
    if (names.has(name.text)) return false;
  }
  return true;
}

const read = new WeakMap<SourceFile, FileFacts>();

function factsOf(file: SourceFile): FileFacts {
  let facts = read.get(file);
  if (facts) return facts;
  const found: FileFacts = { writes: new Map(), directEval: undefined, exported: new Map(), star: undefined, stars: [] };
  const first = (before: Node | undefined, node: Node) => (before && before.pos <= node.pos ? before : node);
  const add = (name: Identifier) => {
    const list = found.writes.get(name.text);
    if (list) list.push(name);
    else found.writes.set(name.text, [name]);
  };
  const todo: Node[] = [file];
  for (let node = todo.pop(); node; node = todo.pop()) {
    switch (node.kind) {
      case SyntaxKind.BinaryExpression: {
        const { left, operatorToken } = node as BinaryExpression;
        if (operatorToken.kind >= SyntaxKind.FirstAssignment && operatorToken.kind <= SyntaxKind.LastAssignment) writtenBy(left, add);
        break;
      }
      case SyntaxKind.PrefixUnaryExpression:
      case SyntaxKind.PostfixUnaryExpression: {
        const { operator, operand } = node as PrefixUnaryExpression | PostfixUnaryExpression;
        if (operator === SyntaxKind.PlusPlusToken || operator === SyntaxKind.MinusMinusToken) writtenBy(operand, add);
        break;
      }
      case SyntaxKind.ForInStatement:
      case SyntaxKind.ForOfStatement: {
        const { initializer } = node as ForInStatement | ForOfStatement;
        if (initializer.kind !== SyntaxKind.VariableDeclarationList) writtenBy(initializer, add);
        break;
      }
      case SyntaxKind.CallExpression: {
        // `eval?.()` is not a direct eval, and neither is any other way to reach the function `eval`.
        const { expression, questionDotToken } = node as CallExpression;
        const callee = bare(expression);
        if (!questionDotToken && callee.kind === SyntaxKind.Identifier && (callee as Identifier).text === 'eval') {
          found.directEval = first(found.directEval, node);
        }
        break;
      }
    }
    node.forEachChild((child) => { todo.push(child); });
  }
  for (const statement of file.statements) {
    if (statement.kind === SyntaxKind.ExportDeclaration) {
      const { exportClause, isTypeOnly } = statement as ExportDeclaration;
      if (!exportClause) {
        if (!isTypeOnly) {
          found.star = first(found.star, statement);
          found.stars.push(statement as ExportDeclaration);
        }
      } else if (exportClause.kind === SyntaxKind.NamespaceExport) {
        found.exported.set((exportClause as NamespaceExport).name.text, exportClause);
      } else {
        for (const specifier of (exportClause as NamedExports).elements) found.exported.set(specifier.name.text, specifier);
      }
    } else if (hasModifier(statement, SyntaxKind.ExportKeyword) && !isDeclared(statement)) {
      // A default export is exported as `default`, not under its own name, which another export can have.
      if (hasModifier(statement, SyntaxKind.DefaultKeyword)) {
        found.exported.set('default', statement);
        continue;
      }
      const names = new Set<string>();
      if (statement.kind === SyntaxKind.VariableStatement) {
        for (const declaration of (statement as VariableStatement).declarationList.declarations) namesIn(declaration, names);
      } else namesIn(statement, names);
      for (const name of names) found.exported.set(name, statement);
    }
  }
  read.set(file, facts = found);
  return facts;
}

// The values that the file exports, by name. Asked for once per file.
const exportsRead = new WeakMap<SourceFile, Promise<Map<string, Symbol>>>();

function exportsOf(file: SourceFile, checker: Checker): Promise<Map<string, Symbol>> {
  let exports = exportsRead.get(file);
  if (!exports) {
    exportsRead.set(file, exports = (async () => {
      const module = await checker.getSymbolAtLocation(file);
      const found = module ? await checker.getExportsOfModule(module) : [];
      return new Map(found.map((symbol) => [symbol.name, symbol]));
    })());
  }
  return exports;
}

// Whether the file gives its callers a value under the name: a type is not in the compiled file.
// Call inside OpenProject.analyze().
export async function exportsValue(file: SourceFile, name: string, checker: Checker): Promise<boolean> {
  let symbol = (await exportsOf(file, checker)).get(name);
  if (symbol && symbol.flags & SymbolFlags.Alias) symbol = await checker.getAliasedSymbol(symbol);
  return symbol !== undefined && (symbol.flags & SymbolFlags.Value) !== 0;
}

type Loader = Pick<ProjectTarget, 'packageOf' | 'readable' | 'runsAsCommonJs'>;

const DECLARATION = /\.d(\.[^./\\]+)?\.[cm]?ts$/;
const INSTALLED = /[\\/]node_modules[\\/]/;

// Whether `to` is in the package that the path names, and `from` is not.
function ofOtherPackage(target: Loader, specifier: string, from: string, to: string): boolean {
  const owner = target.packageOf(to);
  return owner !== undefined && owner.name === /^(@[^/]+\/)?[^/]+/.exec(specifier)?.[0] &&
    owner.manifest !== target.packageOf(from)?.manifest;
}

// Why an `export *` can pass on a name that the compiler does not list, or undefined. When it can, `export *`
// gives a caller what the compiler does not know of. A package's type files are trusted to say what the package
// exports. `seen` ends the circles.
async function unseen(
  star: ExportDeclaration, checker: Checker, target: Loader, seen: Set<SourceFile>,
): Promise<string | undefined> {
  const from = star.getSourceFile();
  const specifier = (star.moduleSpecifier as StringLiteral).text;
  const where = `export * from "${specifier}"`;
  const ofPackage = !/^[./#]/.test(specifier);
  const module = await checker.getSymbolAtLocation(star.moduleSpecifier!);
  const files: SourceFile[] = [];
  let described = false;
  let onlyDeclared = false;
  for (const handle of module?.declarations ?? []) {
    // The declaration's file is asked for, and a long number at its start would crash the compiler.
    if (!target.readable(handle.path)) return `${where}, whose module is in a file that the compiler cannot read`;
    const declaration = await handle.resolve();
    if (declaration?.kind === SyntaxKind.SourceFile) files.push(declaration as Node as SourceFile);
    else if (declaration?.kind === SyntaxKind.ModuleDeclaration && (declaration as ModuleDeclaration).body) {
      // `declare module "name"`. For a path it is never the file that Node loads.
      if (ofPackage && INSTALLED.test(declaration.getSourceFile().fileName)) described = true;
      else onlyDeclared = true;
    }
  }
  // Beside a file, a `declare module` only adds to what the file has.
  if (!files.length) {
    if (onlyDeclared) return `${where}, whose module is only declared in the project`;
    return described ? undefined : `${where}, for which the compiler has no module`;
  }
  for (const file of files) {
    // A type file that the project wrote itself, beside the JavaScript that Node loads. `paths`, and a package
    // that names itself, can lead a package path to one: only another package's own type files are trusted.
    if (DECLARATION.test(file.fileName) && !DECLARATION.test(from.fileName) && !INSTALLED.test(file.fileName) &&
      !(ofPackage && ofOtherPackage(target, specifier, from.fileName, file.fileName))) {
      return `${where}, which reads a declaration file of the project`;
    }
    if (seen.has(file)) continue;
    seen.add(file);
    // Node also passes on "module.exports" from CommonJS, and the names that it finds there are its own.
    if (await target.runsAsCommonJs(file)) return `${where}, which reads a CommonJS module`;
    for (const next of factsOf(file).stars) {
      const found = await unseen(next, checker, target, seen);
      if (found) return found;
    }
  }
}

function at(file: SourceFile, node: Node): { where: string; range: Replacement['range'] } {
  const start = node.getStart(file);
  const lines = file.text.slice(0, start).split(/\r\n|[\n\r\u2028\u2029]/);
  return { where: `line ${lines.length}, column ${lines.at(-1)!.length + 1}`, range: { start, end: node.end } };
}

/**
 * Each way in which the file of `fn`, a function declaration at its top level, can give a caller another
 * function under the name of `fn`. Empty when there is none. For a target and for a function that a target
 * calls. A local variable of the same name refuses nothing.
 * Call inside OpenProject.analyze().
 */
export async function replacements(
  fn: FunctionNode, checker: Checker, target: Loader & Pick<ProjectTarget, 'runsAsScript'>,
): Promise<Replacement[]> {
  const file = fn.getSourceFile();
  const named = nameOf(fn);
  const name = named.text;
  // The function's own `export`: on the declaration, or on the statement of its constant.
  const own_ = statementOf(fn);
  const found: Replacement[] = [];
  const refuse = (node: Node, message: (where: string) => string) => {
    const { where, range } = at(file, node);
    found.push({ message: message(where), range });
  };

  // As CommonJS a script gives its callers what it wants through `module.exports`, `this` or `require`, and as a
  // classic script it shares its functions with every other script.
  if (target.runsAsScript) {
    refuse(named, () =>
      `the compiled file has no import and no export, so it runs as a script, where ${name} can be replaced; export the function`);
    return found;
  }
  const facts = factsOf(file);
  // The compiler is asked only for a file that has something to judge.
  let asked: Promise<number> | undefined;
  const own = () => (asked ??= checker.getSymbolAtLocation(named).then((symbol) => symbol!.id));

  const assigned = facts.writes.get(name)?.filter(reachesTopLevel).sort((a, b) => a.pos - b.pos)[0];
  if (assigned) refuse(assigned, (where) => `${name} is assigned at ${where}, so a call can run another function`);

  if (facts.directEval) refuse(facts.directEval, (where) => `a direct eval at ${where} can assign ${name}, so a call can run another function`);

  // A function that is exported as `then` makes the module a thenable: `await import()` calls it.
  if (name === 'then' && facts.exported.has('then')) {
    refuse(facts.exported.get('then')!, (where) =>
      `the file exports then, at ${where}, through which a caller can get another function`);
  }

  // Under its own name a caller has to get the function. `await import()` calls an export named `then` and
  // hands out what it resolves to, and `require` gives an export named "module.exports" in place of all.
  // With `export *`, a type under one of these names hides from the compiler a value that Node still gives, so
  // every symbol there that is not the function counts.
  for (const exported of new Set([name, 'then', 'module.exports'])) {
    const node = facts.exported.get(exported) ?? facts.star;
    // The function's own `export` is the function under its own name only: one statement can export other names.
    if (!node || (exported === name && node.pos === own_.pos)) continue;
    if (!facts.star && node.kind === SyntaxKind.ExportSpecifier && (node as ExportSpecifier).isTypeOnly) continue;
    let symbol = (await exportsOf(file, checker)).get(exported);
    if (!symbol) continue;
    if (symbol.flags & SymbolFlags.Alias) symbol = await checker.getAliasedSymbol(symbol);
    if ((exported === name && symbol.id === await own()) || (!facts.star && !(symbol.flags & SymbolFlags.Value))) continue;
    refuse(node, (where) => exported === name
      ? `the file exports something else as ${name}, at ${where}, so a caller can get another function`
      : `the file exports ${exported === 'then' ? exported : `"${exported}"`}, at ${where}, through which a caller can get another function`);
  }
  // One reason is enough, and the walk asks the compiler about each file on the way.
  const seen = new Set([file]);
  for (const star of found.length ? [] : facts.stars) {
    const reason = await unseen(star, checker, target, seen);
    if (!reason) continue;
    refuse(star, (where) =>
      `the file exports all of "${(star.moduleSpecifier as StringLiteral).text}", at ${where}, which reaches ${reason}, so a caller can get another function`);
    break;
  }
  return found;
}
