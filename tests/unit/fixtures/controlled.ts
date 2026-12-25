// Takes TypeScript with loops and calls into the typed form. What subset.ts, contracts.ts and calls.ts give
// for them (LoopCheck, the callee of each call, the modeled fields) is made here from the syntax alone, for
// the small programs of these tests: names are told apart by their text.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SyntaxKind, type BinaryExpression, type Block, type CallExpression, type ForStatement, type Identifier,
  type ImportDeclaration, type InterfaceDeclaration, type NamedImports, type Node, type ObjectLiteralExpression,
  type ParenthesizedExpression, type PropertyAccessExpression, type PropertyAssignment, type PropertySignatureDeclaration,
  type TypeLiteralNode, type TypeReferenceNode, type VariableDeclarationList, type VariableStatement,
  type WhileStatement,
} from 'typescript/ast';
import { parseClauses, type Clause, type TargetContract } from '../../../src/frontend/contracts.ts';
import { openProject, type ProjectTarget } from '../../../src/frontend/project.ts';
import type { RecordType } from '../../../src/frontend/records.ts';
import type { ExpressionType, Field, LoopCheck, LoopName, Parameter } from '../../../src/frontend/subset.ts';
import type { FunctionIr } from '../../../src/lower/ir.ts';
import { lowerFunction, type Callee } from '../../../src/lower/lower.ts';
import type { ValueType } from '../../../src/values.ts';
import { clauseSpan } from './lowered.ts';

export interface Controlled {
  symbol: string;
  /** `a.ts` when left out. */
  file?: string;
  requires?: string[];
  ensures?: string[];
  /** `w a.value` or `r b.value`. */
  effects?: string[];
  /** The clauses of each loop, in source order. */
  invariants?: string[][];
  /** For a name that is called: the target that stands for it, as `b.ts:step`, in place of the one that it names. */
  bound?: Record<string, string>;
}

function unwrapped(node: Node): Node {
  while (node.kind === SyntaxKind.ParenthesizedExpression) node = (node as ParenthesizedExpression).expression;
  return node;
}

function children(node: Node): Node[] {
  const found: Node[] = [];
  node.forEachChild((child) => { found.push(child); });
  return found;
}

const everyNode = (node: Node): Node[] => [node, ...children(node).flatMap(everyNode)];
const textOf = (node: Node) => (node as Identifier).text;
const VALUE_TYPES: Partial<Record<SyntaxKind, ValueType>> = {
  [SyntaxKind.BigIntKeyword]: 'bigint', [SyntaxKind.BooleanKeyword]: 'boolean', [SyntaxKind.NumberKeyword]: 'number',
};

const recordOf = (fields: Field[]): RecordType => ({
  declaration: undefined,
  members: new Map(fields.map(({ name, type }) => [name, { kind: 'value' as const, type, readonly: false }])),
});

/** The typed form of each function, in the order of `contracts`. A callee stands before its callers. */
export async function lowerControl(source: string | Record<string, string>, contracts: Controlled[]): Promise<FunctionIr[]> {
  const files = typeof source === 'string' ? { 'a.ts': source } : source;
  const targets = contracts.map((contract) => ({ ...contract, file: contract.file ?? 'a.ts' }));
  const full = targets.map((one, i): TargetContract => {
    const clauses = (list: string, texts: string[]): Clause[] => texts.map((text, n) =>
      ({ id: `${list}[${n}]`, text, span: clauseSpan(`${i}.${one.symbol}`, `${list}[${n}]`) }));
    const effects = (one.effects ?? []).map((text) => {
      const [mode, root, field] = text.split(/[ .]/) as [string, string, string];
      return { root, field, mode: mode === 'w' ? 'write' as const : 'read' as const };
    });
    return {
      file: one.file, symbol: one.symbol,
      requires: clauses('requires', one.requires ?? []), ensures: clauses('ensures', one.ensures ?? []), effects,
      effectSpans: effects.map((_, n) => ({
        root: clauseSpan(`${i}.${one.symbol}`, `effects[${n}].root`), field: clauseSpan(`${i}.${one.symbol}`, `effects[${n}].field`),
      })),
      // The position of each loop is put in when its file is read.
      invariants: (one.invariants ?? []).map((texts, n) =>
        ({ id: `invariants[${n}]`, loop: { startByte: 0, endByte: 0 }, clauses: clauses(`invariants[${n}].clauses`, texts) })),
    };
  });
  const parsed = await parseClauses(full.flatMap((c) => [...c.requires, ...c.ensures, ...c.invariants.flatMap((e) => e.clauses)]));

  const dir = mkdtempSync(join(tmpdir(), 'viper-ts-control-'));
  try {
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, target: 'es2022', module: 'es2022', moduleResolution: 'bundler', allowUnreachableCode: true },
      files: Object.keys(files),
    }));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const project = await openProject({ projectFile: join(dir, 'tsconfig.json'), projectCompiler: 'skip' });
    try {
      const found: ProjectTarget[] = [];
      for (const { file, symbol } of targets) found.push(await project.target(file, symbol));
      const lowered: FunctionIr[] = [];
      const modeled: Set<string>[] = [];
      for (const [i, target] of found.entries()) {
        lowered.push(await project.analyze(async () => {
          const read = frontend(target, targets[i]!, full[i]!, targets, lowered, modeled);
          return lowerFunction(target, full[i]!, read.signature, parsed, read.loops, read.callees);
        }));
      }
      return lowered;
    } finally {
      await project.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function frontend(
  target: ProjectTarget, one: Controlled & { file: string }, contract: TargetContract,
  targets: (Controlled & { file: string })[], lowered: FunctionIr[], modeled: Set<string>[],
) {
  const fn = target.node;
  const source = fn.getSourceFile();
  // The fields of the interfaces of all files, in the order of their declaration in this file and then as read.
  const interfaces = new Map<string, Field[]>();
  const members = (nodes: Iterable<Node>): Field[] => [...nodes].map((member) => {
    const { name, type } = member as PropertySignatureDeclaration;
    return { name: textOf(name), type: VALUE_TYPES[type!.kind]! };
  });
  for (const node of everyNode(source)) {
    if (node.kind !== SyntaxKind.InterfaceDeclaration) continue;
    const { name, members: list } = node as InterfaceDeclaration;
    interfaces.set(name.text, members(list));
  }
  const literals = everyNode(source).filter((node) => node.kind === SyntaxKind.TypeLiteral)
    .flatMap((node) => members((node as TypeLiteralNode).members));
  const all = new Map([...[...interfaces.values()].flat(), ...literals].map((field) => [field.name, field]));
  const writtenType = (node: Node): ExpressionType => {
    const value = VALUE_TYPES[node.kind];
    if (value) return value;
    if (node.kind === SyntaxKind.TypeLiteral) return recordOf(members((node as TypeLiteralNode).members));
    return recordOf(interfaces.get(textOf((node as TypeReferenceNode).typeName))!);
  };

  const body = everyNode(fn.body!);
  const imports = everyNode(source).filter((node) => node.kind === SyntaxKind.ImportDeclaration).flatMap((node) => {
    const { moduleSpecifier, importClause } = node as ImportDeclaration;
    const file = `${textOf(moduleSpecifier).replace(/^\.\//, '').replace(/\.js$/, '')}.ts`;
    const bindings = importClause!.namedBindings as NamedImports;
    return [...bindings.elements].map(({ name, propertyName }) => [name.text, `${file}:${textOf(propertyName ?? name)}`] as const);
  });
  const callees = new Map<CallExpression, Callee>();
  const calledFields = new Set<string>();
  for (const node of body) {
    if (node.kind !== SyntaxKind.CallExpression) continue;
    const { text } = (node as CallExpression).expression as Identifier;
    const local = targets.some((t) => t.file === one.file && t.symbol === text) ? `${one.file}:${text}` : undefined;
    const wanted = one.bound?.[text] ?? local ?? new Map(imports).get(text);
    const index = targets.findIndex((t) => `${t.file}:${t.symbol}` === wanted);
    const callee = lowered[index];
    if (!callee) throw new TypeError(`no callee before ${one.symbol} for ${text}`);
    callees.set(node as CallExpression, { file: targets[index]!.file, symbol: targets[index]!.symbol, target: index, fn: callee });
    for (const { field } of callee.effects) calledFields.add(field);
  }

  // The modeled fields: those that the body reads, writes or creates, and those of effects, also of callees.
  const named = new Set([...calledFields, ...contract.effects.map(({ field }) => field)]);
  for (const node of body) {
    if (node.kind === SyntaxKind.PropertyAccessExpression) named.add(textOf((node as PropertyAccessExpression).name));
    if (node.kind === SyntaxKind.ObjectLiteralExpression) {
      for (const member of (node as ObjectLiteralExpression).properties) named.add(textOf((member as PropertyAssignment).name));
    }
  }
  modeled.push(named);
  const fields = [...all.values()].filter(({ name }) => named.has(name));
  const modeledOf = (type: RecordType) => fields.filter(({ name }) => type.members.has(name));

  const assigned = new Set(body.flatMap((node) => {
    const binary = node as BinaryExpression;
    return node.kind === SyntaxKind.BinaryExpression && binary.operatorToken.kind === SyntaxKind.EqualsToken &&
      binary.left.kind === SyntaxKind.Identifier ? [textOf(binary.left)] : [];
  }));
  const parameters = fn.parameters.map((parameter): Parameter => {
    const name = textOf(parameter.name);
    const type = writtenType(parameter.type!);
    return typeof type === 'string' ? { name, type } : { name, type: 'record', fields: modeledOf(type) };
  });
  const result = writtenType(fn.type!) as ValueType;

  // The loops, each with the names in scope directly before it and those of its `init`.
  const loops: LoopCheck[] = [];
  const spans: LoopCheck['span'][] = [];
  const typeOfValue = (node: Node, scope: Map<string, LoopName>): ExpressionType => {
    const value = unwrapped(node);
    if (value.kind === SyntaxKind.ObjectLiteralExpression) {
      return recordOf([...(value as ObjectLiteralExpression).properties]
        .map((member) => all.get(textOf((member as PropertyAssignment).name))!));
    }
    if (value.kind === SyntaxKind.Identifier) return scope.get(textOf(value))!.type;
    if (value.kind === SyntaxKind.ConditionalExpression) return typeOfValue((value as { whenTrue: Node } & Node).whenTrue, scope);
    return 'bigint';
  };
  const declare = (list: VariableDeclarationList, scope: Map<string, LoopName>) => {
    for (const { name, type, initializer } of list.declarations) {
      const text = textOf(name);
      scope.set(text, {
        name: text, type: type ? writtenType(type) : typeOfValue(initializer!, scope), parameter: false, assigned: assigned.has(text),
      });
    }
  };
  const walk = (node: Node, scope: Map<string, LoopName>): void => {
    if (node.kind === SyntaxKind.Block) {
      const inner = new Map(scope);
      for (const statement of (node as Block).statements) walk(statement, inner);
    } else if (node.kind === SyntaxKind.VariableStatement) {
      declare((node as VariableStatement).declarationList, scope);
    } else if (node.kind === SyntaxKind.WhileStatement || node.kind === SyntaxKind.ForStatement) {
      const inner = new Map(scope);
      let condition: Node;
      let update: Node | undefined;
      if (node.kind === SyntaxKind.WhileStatement) condition = (node as WhileStatement).expression;
      else {
        const header = node as ForStatement;
        if (header.initializer?.kind === SyntaxKind.VariableDeclarationList) {
          declare(header.initializer as VariableDeclarationList, inner);
        }
        condition = header.condition!;
        update = header.incrementor;
      }
      const span = target.position(node);
      spans.push(span);
      loops.push({
        node: node as WhileStatement, span, scope: [...inner.values()], condition: target.position(unwrapped(condition)),
        update: update ? target.position(unwrapped(update)) : null,
      });
      walk((node as WhileStatement).statement, inner);
    } else for (const child of children(node)) walk(child, scope);
  };
  walk(fn.body!, new Map(parameters.map(({ name }, i): [string, LoopName] => {
    const type = writtenType(fn.parameters[i]!.type!);
    return [name, { name, type, parameter: true, assigned: assigned.has(name) }];
  })));
  if (contract.invariants.length !== spans.length) throw new TypeError(`${one.symbol} has ${spans.length} loops`);
  for (const [i, entry] of contract.invariants.entries()) entry.loop = { startByte: spans[i]!.startByte, endByte: spans[i]!.endByte };

  return { signature: { parameters, returnType: result, fields }, loops, callees };
}
