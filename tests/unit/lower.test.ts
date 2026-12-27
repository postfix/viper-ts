import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SyntaxKind, type Node } from 'typescript/ast';
import type { Expression, FunctionIr, Statement, Variable } from '../../src/lower/ir.ts';
import { emitProgram } from '../../src/silver/emit.ts';
import { ruleFor } from '../../src/lower/lower.ts';
import { lowerControl, type Controlled } from './fixtures/controlled.ts';
import { clauseSpan, lower, lowerUnchecked } from './fixtures/lowered.ts';

const LIMIT = { timeout: 600_000 };

// The typed form as short text, without source locations.
const name = (v: Variable) => `${v.kind}:${v.index}:${v.name}:${v.type}`;
function expression(e: Expression): string {
  switch (e.kind) {
    case 'literal': return `${e.value}:${e.type}`;
    case 'variable': return `${e.variable.kind[0]}${e.variable.index}_${e.variable.name}`;
    case 'unary': return `(${e.operator} ${expression(e.operand)}):${e.type}`;
    case 'wrap': return `wrap(${expression(e.operand)}):${e.type}`;
    case 'narrow': return `narrow(${expression(e.operand)}):${e.type}`;
    case 'length': return `length(${expression(e.operand)})`;
    case 'array-length': return `array-length(${expression(e.operand)})`;
    case 'array-literal': return `[${e.elements.map(expression).join(', ')}]:${e.type}`;
    case 'element': return `element(${expression(e.array)}, ${expression(e.index)}):${e.type}`;
    case 'binary': return `(${e.operator} ${expression(e.left)} ${expression(e.right)}):${e.type}`;
    case 'conditional':
      return `(? ${expression(e.condition)} ${expression(e.whenTrue)} ${expression(e.whenFalse)}):${e.type}`;
    case 'element-field': return `${expression(e.object)}.${e.field}:${e.state}:${e.type}`;
    case 'field': return `${object(e.object)}.${e.field}:${e.state}:${e.type}`;
    case 'allocate': return `{${e.fields.map(({ name, value }) => `${name}: ${expression(value)}`).join(', ')}}`;
    case 'call': return `call${e.callee}(${e.arguments.map(expression).join(', ')}):${e.type}`;
    case 'quantifier': return `(${e.quantifier} ${e.ranges.map((r) => `${r.variable.name} ${expression(r.start)} ${expression(r.end)}`).join(' ')} ${expression(e.body)})`;
  }
}
const object = (v: Variable) => `${v.kind[0]}${v.index}_${v.name}`;
const statements = (list: Statement[]): unknown[] => list.map((s) =>
  s.kind === 'assign' ? `${expression({ kind: 'variable', variable: s.variable, type: s.variable.type, span: s.span })} = ${expression(s.value)}`
    : s.kind === 'return' ? `return ${expression(s.value)}`
    : s.kind === 'write' ? `${object(s.object)}.${s.field} = ${expression(s.value)}`
    : s.kind === 'write-element-field' ? `${expression(s.object)}.${s.field} = ${expression(s.value)}`
    : s.kind === 'write-element' ? `${expression(s.array)}[${expression(s.index)}] = ${expression(s.value)}`
      : s.kind === 'if' ? { if: expression(s.condition), then: statements(s.thenBody), else: statements(s.elseBody) }
      : s.kind === 'evaluate' ? `evaluate ${expression(s.value)}`
      : {
        [s.form]: expression(s.condition), index: s.index, test: statements(s.test), body: statements(s.body),
        update: statements(s.update), invariants: s.invariants.map((c) => `${c.id} ${expression(c.expression)}`),
        scope: s.scope.map((v) => `${object(v)}{${v.fields?.join(' ')}}`),
      });
const summary = (fn: FunctionIr) => ({
  parameters: fn.parameters.map(name),
  locals: fn.locals.map(name),
  body: statements(fn.body),
  requires: fn.requires.map((c) => `${c.id} ${expression(c.expression)}`),
  ensures: fn.ensures.map((c) => `${c.id} ${expression(c.expression)}`),
});

async function one(source: string, requires: string[] = [], ensures: string[] = []) {
  const [fn] = await lower(source, [{ symbol: 'f', requires, ensures }]);
  return fn!;
}

// subset.ts and contracts.ts refuse all of these first. A TypeError reaches the caller of analyze()
// as INTERNAL_ERROR; another error would count as a failure of the compiler.
test('what it does not know, it refuses with a TypeError', LIMIT, async () => {
  const bodies = ['x.b = 1n;', 'x[0] = 1n;', 'x! = 1n;', 'x ??= 1n;', 'var y = 1n;', 'throw x;',
    // A loop and a call that no check stands behind.
    'while (x > 0n) { }', 'for (;;) { }', 'body0(x);', 'const y = body0(x);'];
  const heads = ['(x: bigint = 1n)', '(x?: bigint)', '(...x: bigint[])', '(readonly x: bigint)', '({ x }: { x: bigint })'];
  const declarations = [
    ...bodies.map((body, i) => `function body${i}(x: bigint): bigint { ${body} return x; }`),
    ...heads.map((head, i) => `function head${i}${head}: bigint { return 1n; }`),
    'async function modified0(x: bigint): bigint { return x; }',
    'function* modified1(x: bigint): bigint { return x; }',
  ];
  const clauses = ['"old"(x) > 0n', 'old?.(x) > 0n', 'x + 1n'];
  const examples = [
    ...declarations.map((text) => ({ symbol: /function\*? (\w+)/.exec(text)![1]! })),
    ...clauses.map((clause, i) => ({ symbol: `clause${i}`, ensures: [clause] })),
    { symbol: 'entry', requires: ['old(x) > 0n'] },
    { symbol: 'exported', ensures: ['result === old(x)'] },
  ];
  const source = [...declarations, ...[...clauses, 'entry'].map((_, i) => i).map((i) =>
    `function ${i < clauses.length ? `clause${i}` : 'entry'}(x: bigint): bigint { return x; }`),
  'export function exported(x: bigint): bigint { return x; }'].join('\n');
  const found = await lowerUnchecked(source, examples);
  assert.deepEqual(Object.fromEntries(examples.map((e, i) => [e.symbol, found[i]])),
    Object.fromEntries(examples.map((e) => [e.symbol, e.symbol === 'exported' ? 'lowered' : 'TypeError'])));
});

test('a division after a return is still in the program', LIMIT, async () => {
  const fn = await one('function f(x: bigint): bigint { return x; return 1n / x; }');
  assert.deepEqual(emitProgram(fn).obligations.map((o) => o.kind), ['source_division']);
});

test('parentheses are dropped, also very many of them', LIMIT, async () => {
  const fn = await one(`function f(x: bigint): bigint { return ${'('.repeat(3000)}(x) + ((1n))${')'.repeat(3000)}; }`,
    [], ['((result) === (((x))) + 1n)']);
  assert.deepEqual(summary(fn).body, ['return (+ p0_x 1:bigint):bigint']);
  assert.deepEqual(summary(fn).ensures, ['ensures[0] (=== r-1_result (+ p0_x 1:bigint):bigint):boolean']);
});

test('variables are numbered in source order, and shadowed names stay separate', LIMIT, async () => {
  const fn = await one(`function f(x: bigint, y: boolean): bigint {
    const a = x, b = y;
    let r = a;
    { const a = !b; let r = a; r = !r; }
    if (b) { const r = 1n; return r; }
    return r;
  }`);
  assert.deepEqual(summary(fn), {
    parameters: ['parameter:0:x:bigint', 'parameter:1:y:boolean'],
    locals: ['local:2:a:bigint', 'local:3:b:boolean', 'local:4:r:bigint', 'local:5:a:boolean', 'local:6:r:boolean',
      'local:7:r:bigint'],
    body: ['l2_a = p0_x', 'l3_b = p1_y', 'l4_r = l2_a', 'l5_a = (! l3_b):boolean', 'l6_r = l5_a',
      'l6_r = (! l6_r):boolean', { if: 'l3_b', then: ['l7_r = 1:bigint', 'return l7_r'], else: [] }, 'return l4_r'],
    requires: [],
    ensures: [],
  });
});

test('an assigned parameter gets a copy, and clauses keep the parameter', LIMIT, async () => {
  const fn = await one(`function f(x: bigint, y: bigint, z: bigint): bigint {
    let a = y;
    if (z > 0n) { z = a; }
    { x = x + z; }
    return x;
  }`, ['x > z'], ['result === old(x) + z']);
  assert.deepEqual(summary(fn), {
    parameters: ['parameter:0:x:bigint', 'parameter:1:y:bigint', 'parameter:2:z:bigint'],
    locals: ['copy:0:x:bigint', 'copy:2:z:bigint', 'local:3:a:bigint'],
    body: ['c0_x = p0_x', 'c2_z = p2_z', 'l3_a = p1_y',
      { if: '(> c2_z 0:bigint):boolean', then: ['c2_z = l3_a'], else: [] }, 'c0_x = (+ c0_x c2_z):bigint', 'return c0_x'],
    requires: ['requires[0] (> p0_x p2_z):boolean'],
    ensures: ['ensures[0] (=== r-1_result (+ p0_x p2_z):bigint):boolean'],
  });
  // One object for each variable.
  const [first, ...rest] = fn.body;
  assert.ok(first!.kind === 'assign' && first!.variable === fn.locals[0]);
  const last = rest.at(-1)!;
  assert.ok(last.kind === 'return' && last.value.kind === 'variable' && last.value.variable === fn.locals[0]);
});

test('a variable inside the function with the name of an assigned parameter is not the parameter', LIMIT, async () => {
  const fn = await one('function f(x: bigint): bigint { { let x = 1n; x = 2n; } return x; }');
  assert.deepEqual(summary(fn).locals, ['local:1:x:bigint']);
  assert.deepEqual(summary(fn).body, ['l1_x = 1:bigint', 'l1_x = 2:bigint', 'return p0_x']);
});

test('literals keep their value in every written form', LIMIT, async () => {
  const fn = await one(`function f(x: boolean): boolean {
    const a = 0x1Fn, b = 0o17n, c = 0b101n, d = 1_000_000n, e = 0n, g = 0XABn, h = 123456789012345678901234567890n;
    return x ? true : false;
  }`);
  assert.deepEqual(summary(fn).body, ['l1_a = 31:bigint', 'l2_b = 15:bigint', 'l3_c = 5:bigint', 'l4_d = 1000000:bigint',
    'l5_e = 0:bigint', 'l6_g = 171:bigint', 'l7_h = 123456789012345678901234567890:bigint',
    'return (? p0_x true:boolean false:boolean):boolean']);
});

test('every operator keeps its own meaning', LIMIT, async () => {
  const binary = ['+', '-', '*', '/', '%', '<', '<=', '>', '>='];
  const either = ['===', '!=='];
  const source = `function f(x: bigint, y: bigint, p: boolean, q: boolean): boolean {
    ${binary.map((op, i) => `const n${i} = x ${op} y;`).join('\n')}
    ${either.map((op, i) => `const e${i} = x ${op} y, g${i} = p ${op} q;`).join('\n')}
    const a = p && q, o = p || q, t = !p, m = -x;
    return p;
  }`;
  const clauses = [...either.flatMap((op) => [`x ${op} y`, `p ${op} q`]), 'p && q', 'p || q', '!p', '-x === y'];
  const fn = await one(source, clauses);
  const comparison = (op: string) => (['<', '<=', '>', '>='].includes(op) ? 'boolean' : 'bigint');
  assert.deepEqual(summary(fn).body.slice(0, -1).map((line) => (line as string).replace(/^\S+ = /, '')), [
    ...binary.map((op) => `(${op} p0_x p1_y):${comparison(op)}`),
    ...either.flatMap((op) => [`(${op} p0_x p1_y):boolean`, `(${op} p2_p p3_q):boolean`]),
    '(&& p2_p p3_q):boolean', '(|| p2_p p3_q):boolean', '(! p2_p):boolean', '(- p0_x):bigint',
  ]);
  assert.deepEqual(summary(fn).requires.map((c) => c.replace(/^\S+ /, '')), [
    ...either.flatMap((op) => [`(${op} p0_x p1_y):boolean`, `(${op} p2_p p3_q):boolean`]),
    '(&& p2_p p3_q):boolean', '(|| p2_p p3_q):boolean', '(! p2_p):boolean', '(=== (- p0_x):bigint p1_y):boolean',
  ]);
});

test('if, else and else if, with and without braces', LIMIT, async () => {
  const fn = await one(`function f(x: bigint): bigint {
    if (x > 0n) return 1n; else if (x < 0n) { return -1n; } else { { return 0n; } }
  }`);
  assert.deepEqual(summary(fn).body, [{
    if: '(> p0_x 0:bigint):boolean', then: ['return 1:bigint'],
    else: [{ if: '(< p0_x 0:bigint):boolean', then: ['return (- 1:bigint):bigint'], else: ['return 0:bigint'] }],
  }]);
});

test('source locations: the node in the source, the whole clause string in contracts.json', LIMIT, async () => {
  const source = 'export function f(x: bigint): bigint {\n  return x / (2n);\n}';
  const fn = await one(source, ['x > 0n'], ['result / 2n <= x']);
  const text = (span: { startUtf16: number; endUtf16: number }) => source.slice(span.startUtf16, span.endUtf16);
  const [ret] = fn.body;
  assert.ok(ret!.kind === 'return' && ret.value.kind === 'binary');
  assert.equal(text(fn.span), source);
  assert.equal(text(ret!.span), 'return x / (2n);');
  assert.equal(text(ret.value.span), 'x / (2n)');
  assert.equal(ret.value.span.file, 'a.ts');
  for (const [list, id] of [[fn.requires, 'requires[0]'], [fn.ensures, 'ensures[0]']] as const) {
    const clause = list[0]!;
    assert.deepEqual(clause.span, clauseSpan('f', id));
    assert.ok(clause.expression.kind === 'binary');
    assert.deepEqual(clause.expression.span, clause.span);
    assert.deepEqual(clause.expression.left.span, clause.span);
  }
});

test('200 nested levels and a chain of 200 else ifs', LIMIT, async () => {
  const sum = `function f(x: bigint): bigint { return x${' + 1n'.repeat(200)}; }`;
  assert.equal((await one(sum)).body.length, 1);
  const chain = `function f(x: bigint): bigint { ${'if (x > 0n) return 1n; else '.repeat(199)}return 0n; }`;
  let [statement] = (await one(chain)).body;
  let levels = 0;
  while (statement!.kind === 'if') [levels, statement] = [levels + 1, statement!.elseBody[0]];
  assert.equal(levels, 199);
});

test('abs gives the program shown in the design', LIMIT, async () => {
  const fn = await one('export function f(x: bigint): bigint { return x < 0n ? -x : x; }',
    [], ['result >= 0n', 'result === x || result === -x']);
  assert.equal(emitProgram({ ...fn, name: 'abs' }).text, `method m_abs(v0_x: Int) returns (r_result: Int)
  ensures (r_result >= 0)
  ensures ((r_result == v0_x) || (r_result == (-v0_x)))
{
  var t0: Bool
  var t1: Int
  var t2: Int
  t0 := (v0_x < 0)
  t1 := (-v0_x)
  t2 := (t0 ? t1 : v0_x)
  r_result := t2
  goto l_end
  label l_end
}
`);
});

test('the syntax and the operand types select a rule and its signature', () => {
  const selected = (syntax: string | null, types: Parameters<typeof ruleFor>[1], result?: Parameters<typeof ruleFor>[2]) => {
    const found = ruleFor(syntax, types, result);
    return found && [found.rule.id, found.signature.result];
  };
  assert.deepEqual(selected('-', ['number']), ['negate-number', 'number']);
  assert.deepEqual(selected('-', ['bigint']), ['negate', 'bigint']);
  assert.deepEqual(selected('-', ['number', 'number']), ['subtract-number', 'number']);
  assert.deepEqual(selected('===', ['boolean', 'boolean']), ['equal-boolean', 'boolean']);
  assert.deepEqual(selected('===', ['number', 'number']), ['equal-number', 'boolean']);
  assert.deepEqual(selected(null, ['boolean', 'number', 'number']), ['conditional-number', 'number']);
  assert.deepEqual(selected(null, ['boolean', 'boolean', 'boolean']), ['conditional-boolean', 'boolean']);
  for (const type of ['bigint', 'boolean', 'number'] as const) {
    assert.deepEqual(selected(null, [], type), [`literal-${type}`, type]);
  }
  for (const [syntax, types] of [['+', ['number', 'bigint']], ['**', ['number', 'number']], ['<', ['bigint', 'number']],
    ['!', ['number']], ['=', ['bigint', 'bigint']], [null, ['number', 'number', 'number']], [null, []]] as const) {
    assert.equal(selected(syntax, [...types]), undefined, `${syntax} ${types.join()}`);
  }
});

test('each number rule, the number literals and the three types in one function', LIMIT, async () => {
  const source = `function f(x: number, y: number, n: bigint, p: boolean): number {
    const a = 1e3, b = -x, c = x + y, d = x - y, e = x * y, g = x / y, h = p ? x : y;
    const i = x < y, j = x <= y, k = x > y, l = x >= y, m = x === y, o = x !== y;
    const q = n + 1n, r = 0x1F, s = 1_000, t = .5, u = 1e400;
    return x;
  }`;
  const fn = await one(source, ['x !== x || x === -0'], ['old(x) / 0.1 > result']);
  assert.deepEqual(summary(fn).body.map((line) => (line as string).replace(/^l\d+_/, '')), [
    'a = 1000:number', 'b = (- p0_x):number', 'c = (+ p0_x p1_y):number', 'd = (- p0_x p1_y):number',
    'e = (* p0_x p1_y):number', 'g = (/ p0_x p1_y):number', 'h = (? p3_p p0_x p1_y):number',
    'i = (< p0_x p1_y):boolean', 'j = (<= p0_x p1_y):boolean', 'k = (> p0_x p1_y):boolean', 'l = (>= p0_x p1_y):boolean',
    'm = (=== p0_x p1_y):boolean', 'o = (!== p0_x p1_y):boolean',
    'q = (+ p2_n 1:bigint):bigint', 'r = 31:number', 's = 1000:number', 't = 0.5:number', 'u = Infinity:number',
    'return p0_x',
  ]);
  assert.deepEqual(summary(fn).requires, ['requires[0] (|| (!== p0_x p0_x):boolean (=== p0_x (- 0:number):number):boolean):boolean']);
  assert.deepEqual(summary(fn).ensures, ['ensures[0] (> (/ p0_x 0.1:number):number r-1_result):boolean']);
});

test('mixed operands throw a TypeError', LIMIT, async () => {
  const sources = ['x + 1', 'x < 1.5', 'x === 0', 'x ? 1 : 2', '!0', 'x % x, 0'];
  const examples = sources.map((_, i) => ({ symbol: `f${i}` }));
  const source = sources.map((e, i) => `function f${i}(x: bigint): bigint { return ${e}; }`).join('\n');
  assert.deepEqual(await lowerUnchecked(source, examples), sources.map(() => 'TypeError'));
});

// The real compiler reads every accepted literal as Viper-TS does, so another reading is put into the tree.
test('a number literal that the compiler reads as another value throws a TypeError', LIMIT, async () => {
  const readAs = (text: string) => (fn: Node): void => {
    if (fn.kind === SyntaxKind.NumericLiteral) Object.defineProperty(fn, 'text', { value: text });
    fn.forEachChild(readAs(text));
  };
  const lowering = (text: string) => lowerUnchecked('function f(): number { return 1; }', [{ symbol: 'f' }], readAs(text));
  assert.deepEqual(await lowering('1'), ['lowered']);
  assert.deepEqual(await lowering('2'), ['TypeError']);
});

const CELL = 'interface Cell { value: bigint }\n';

test('fields, writes and effects of a record function', LIMIT, async () => {
  const [fn] = await lower(`${CELL}export function f(a: Cell, b: Cell): bigint { (a).value = a.value + 1n; return b.value; }`,
    [{ symbol: 'f', effects: ['w a.value', 'r b.value'], requires: ['b.value > 0n'],
      ensures: ['a === b ? result === old(b.value) + 1n : result === old(b.value)', 'a.value === old(a.value) + 1n'] }]);
  assert.deepEqual(summary(fn!), {
    parameters: ['parameter:0:a:record', 'parameter:1:b:record'],
    locals: [],
    body: ['p0_a.value = (+ p0_a.value:current:bigint 1:bigint):bigint', 'return p1_b.value:current:bigint'],
    requires: ['requires[0] (> p1_b.value:current:bigint 0:bigint):boolean'],
    ensures: [
      'ensures[0] (? (=== p0_a p1_b):boolean (=== r-1_result (+ p1_b.value:entry:bigint 1:bigint):bigint):boolean '
        + '(=== r-1_result p1_b.value:entry:bigint):boolean):boolean',
      'ensures[1] (=== p0_a.value:current:bigint (+ p0_a.value:entry:bigint 1:bigint):bigint):boolean',
    ],
  });
  assert.deepEqual(fn!.fields, [{ name: 'value', type: 'bigint' }]);
  assert.deepEqual(fn!.parameters.map((p) => p.fields), [['value'], ['value']]);
  assert.deepEqual(fn!.effects, [
    { id: 'effects[0]', parameter: 0, field: 'value', mode: 'write', span: clauseSpan('f', 'effects[0].field') },
    { id: 'effects[1]', parameter: 1, field: 'value', mode: 'read', span: clauseSpan('f', 'effects[1].field') },
  ]);
  // The write points at `a.f`, the left side; the statement at the whole statement.
  const [write] = fn!.body;
  assert.equal(write!.kind, 'write');
  if (write!.kind !== 'write') return;
  assert.equal(write.targetSpan.startUtf16, write.span.startUtf16);
  assert.equal(write.targetSpan.endUtf16 - write.targetSpan.startUtf16, '(a).value'.length);
});

test('old reads every field in it at entry, also below operators, and old(a) is a', LIMIT, async () => {
  const [fn] = await lower(
    'export function f(a: { v: bigint; o: boolean }, b: { v: bigint; o: boolean }): boolean { return a.o; }',
    [{ symbol: 'f', effects: ['r a.v', 'r a.o', 'r b.v', 'r b.o'], ensures: [
      'old(!a.o && (a.v + -b.v > 0n ? a === b : b.o))',
      'old(a) === a',
      'old((a.o ? a : b) === b) === a.o',
    ] }]);
  assert.deepEqual(summary(fn!).ensures, [
    'ensures[0] (&& (! p0_a.o:entry:boolean):boolean (? (> (+ p0_a.v:entry:bigint (- p1_b.v:entry:bigint):bigint):bigint 0:bigint)'
      + ':boolean (=== p0_a p1_b):boolean p1_b.o:entry:boolean):boolean):boolean',
    'ensures[1] (=== p0_a p0_a):boolean',
    'ensures[2] (=== (=== (? p0_a.o:entry:boolean p0_a p1_b):record p1_b):boolean p0_a.o:current:boolean):boolean',
  ]);
});

test('an assigned record parameter gets a copy, and clauses use the parameter', LIMIT, async () => {
  const [fn] = await lower(`${CELL}export function f(a: Cell, b: Cell): bigint { a = b; a.value = 7n; return a.value; }`,
    [{ symbol: 'f', effects: ['r a.value', 'w b.value'], ensures: ['a.value === old(a.value)'] }]);
  assert.deepEqual(summary(fn!), {
    parameters: ['parameter:0:a:record', 'parameter:1:b:record'],
    locals: ['copy:0:a:record'],
    body: ['c0_a = p0_a', 'c0_a = p1_b', 'c0_a.value = 7:bigint', 'return c0_a.value:current:bigint'],
    requires: [],
    ensures: ['ensures[0] (=== p0_a.value:current:bigint p0_a.value:entry:bigint):boolean'],
  });
});

test('literals, second names, comparisons and choices of records', LIMIT, async () => {
  const [fn] = await lower(
    'export function f(a: { value: bigint; open: boolean }, p: boolean): boolean {\n'
      + '  const c = a; let d = { open: p, value: c.value + 1n }; const e = p ? c : d; d = ({ value: 2n, open: !p });\n'
      + '  return e !== d && e === a;\n}',
    [{ symbol: 'f', effects: ['r a.value'] }]);
  assert.deepEqual(summary(fn!).locals,
    ['local:2:c:record', 'local:3:d:record', 'local:4:e:record']);
  assert.deepEqual(summary(fn!).body, [
    'l2_c = p0_a',
    'l3_d = {open: p1_p, value: (+ l2_c.value:current:bigint 1:bigint):bigint}',
    'l4_e = (? p1_p l2_c l3_d):record',
    'l3_d = {value: 2:bigint, open: (! p1_p):boolean}',
    'return (&& (!== l4_e l3_d):boolean (=== l4_e p0_a):boolean):boolean',
  ]);
  assert.deepEqual(fn!.fields, [{ name: 'open', type: 'boolean' }, { name: 'value', type: 'bigint' }]);
});

test('{ value } means the variable of its block, also when a field has the same name', LIMIT, async () => {
  const [fn] = await lower(
    `${CELL}export function f(n: bigint, p: boolean): bigint { const value = n; let c: Cell = { value }; `
      + 'if (p) { const value = n + 1n; c = { value }; } const d = { value }; return c.value + d.value; }',
    [{ symbol: 'f' }]);
  assert.deepEqual(summary(fn!).body, [
    'l2_value = p0_n',
    'l3_c = {value: l2_value}',
    { if: 'p1_p', then: ['l4_value = (+ p0_n 1:bigint):bigint', 'l3_c = {value: l4_value}'], else: [] },
    'l5_d = {value: l2_value}',
    'return (+ l3_c.value:current:bigint l5_d.value:current:bigint):bigint',
  ]);
});

const COUNT = 'export function count(n: bigint): bigint { let i = 0n; while (i < n) { i = i + 1n; } return i; }';

test('a for is its init and then a loop with its update; loops are numbered in source order', LIMIT, async () => {
  const fn = (await lowerControl(`export function f(n: bigint): bigint {
    let s = 0n;
    for (let i = 0n, j = 1n; i < n; i = i + j) { while (s < i) { s = s + 1n; } }
    for (s = 0n; s < n;) { s = s + 1n; }
    return s;
  }`, [{ symbol: 'f', invariants: [['i <= n'], ['s <= i + j'], ['s >= 0n']] }])).at(-1)!;
  assert.deepEqual(summary(fn).body, [
    'l1_s = 0:bigint', 'l2_i = 0:bigint', 'l3_j = 1:bigint',
    {
      for: '(< l2_i p0_n):boolean', index: 0, test: [],
      body: [{
        while: '(< l1_s l2_i):boolean', index: 1, test: [], body: ['l1_s = (+ l1_s 1:bigint):bigint'], update: [],
        invariants: ['invariants[1].clauses[0] (<= l1_s (+ l2_i l3_j):bigint):boolean'], scope: [],
      }],
      update: ['l2_i = (+ l2_i l3_j):bigint'],
      invariants: ['invariants[0].clauses[0] (<= l2_i p0_n):boolean'], scope: [],
    },
    'l1_s = 0:bigint',
    {
      for: '(< l1_s p0_n):boolean', index: 2, test: [], body: ['l1_s = (+ l1_s 1:bigint):bigint'], update: [],
      invariants: ['invariants[2].clauses[0] (>= l1_s 0:bigint):boolean'], scope: [],
    },
    'return l1_s',
  ]);
});

test('brackets around the condition, the init and the update of a loop change nothing', LIMIT, async () => {
  const lowered = async (loop: string) => (await lowerControl(
    `export function f(n: bigint): bigint { let i = 0n; ${loop} return i; }`, [{ symbol: 'f', invariants: [['i <= n']] }])).at(-1)!;
  const bare = summary(await lowered('for (i = 1n; i < n; i = i + 1n) { } while (i < n) { }  '.replace(/ while.*$/, '')));
  const bracketed = summary(await lowered('for ((i = 1n); ((i < n)); ((i = i + 1n))) { }'));
  assert.deepEqual(bracketed, bare);
});

test('a name in an invariant is the present value, and old names the parameter', LIMIT, async () => {
  const fn = (await lowerControl(`interface Cell { value: bigint }
  export function f(a: Cell, b: Cell, n: bigint): bigint {
    let c = a;
    { const c = b; while (n > 0n) { n = n - 1n; c.value = n; } }
    return c.value;
  }`, [{ symbol: 'f', effects: ['w a.value', 'w b.value'], invariants: [['n <= old(n) && c.value >= old(b.value)']] }])).at(-1)!;
  const [, , , loop] = fn.body;
  assert.ok(loop!.kind === 'loop');
  assert.equal(expression(loop.invariants[0]!.expression),
    '(&& (<= c2_n p2_n):boolean (>= l4_c.value:current:bigint p1_b.value:entry:bigint):boolean):boolean');
  // The hidden outer `c` is one of them: no clause can name it, and the loop keeps its permission.
  assert.deepEqual(loop.scope.map((v) => `${v.kind}:${v.name}:${v.index}:${v.fields}`),
    ['local:c:3:value', 'local:c:4:value']);
});

test('the scope of a loop has the record copies and locals in the order of their declaration', LIMIT, async () => {
  const fn = (await lowerControl(`interface Cell { value: bigint; other: bigint }
  export function f(a: Cell, b: Cell): bigint {
    const n = 0n;
    let c: { value: bigint } = a;
    b = c === b ? b : a;
    const d = { other: n };
    for (let e = a; c === b;) { c = e; }
    return d.other;
  }`, [{ symbol: 'f', effects: ['w a.value'], invariants: [['true']] }])).at(-1)!;
  const loop = fn.body.find((s) => s.kind === 'loop')!;
  assert.ok(loop.kind === 'loop');
  assert.deepEqual(loop.scope.map((v) => `${v.kind}:${v.name}:${v.fields}`),
    ['copy:b:other,value', 'local:c:value', 'local:d:other', 'local:e:other,value']);
});

test('callees are numbered by their first call in the source, also one that no path reaches', LIMIT, async () => {
  const source = `export function one(x: bigint): bigint { return x + 1n; }
    export function two(x: bigint): bigint { return x + 2n; }
    export function three(x: bigint): bigint { return x + 3n; }
    export function f(x: bigint): bigint {
      for (let i = two(x); i < x; i = one(i)) { three(i); }
      return old(x);
      return one(two(x));
    }
    export function old(x: bigint): bigint { return x; }`;
  const contracts: Controlled[] = [
    { symbol: 'one' }, { symbol: 'two' }, { symbol: 'three' }, { symbol: 'old' }, { symbol: 'f', invariants: [['true']] },
  ];
  const fn = (await lowerControl(source, contracts)).at(-1)!;
  assert.deepEqual(fn.callees.map(({ file, symbol, target }) => `${file} ${symbol} ${target}`),
    ['a.ts two 1', 'a.ts one 0', 'a.ts three 2', 'a.ts old 3']);
  const [init, loop, first, second] = summary(fn).body as [string, Record<string, unknown>, string, string];
  assert.equal(init, 'l1_i = call0(p0_x):bigint');
  assert.deepEqual([loop.body, loop.update], [['evaluate call2(l1_i):bigint'], ['l1_i = call1(l1_i):bigint']]);
  // In the body `old` is a function like any other.
  assert.equal(first, 'return call3(p0_x):bigint');
  assert.equal(second, 'return call1(call0(p0_x):bigint):bigint');
});

test('a call that does not fit its callee, and a loop without its invariant, are refused', LIMIT, async () => {
  const fns = await lowerControl(`${COUNT}\nexport function f(n: bigint): bigint { return count(n); }`,
    [{ symbol: 'count', invariants: [['true']] }, { symbol: 'f' }]);
  assert.equal(fns[1]!.callees[0]!.fn, fns[0]);
  // A callee without a loop: the front end reads nothing of a file that hides an error.
  for (const [body, message] of [
    ['return same();', /arguments/], ['return same(true);', /argument x/], ['return same(n, n);', /arguments/],
  ] as const) {
    await assert.rejects(lowerControl(
      `// @ts-nocheck\nexport function same(x: bigint): bigint { return x; }\nexport function f(n: bigint): bigint { ${body} }`,
      [{ symbol: 'same', refused: true }, { symbol: 'f', bound: { same: 'a.ts:same' }, refused: true }]), message, body);
  }
});
