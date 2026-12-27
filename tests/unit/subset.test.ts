import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { API } from 'typescript/async';
import { SyntaxKind, type CallExpression, type FunctionDeclaration, type Identifier, type Node } from 'typescript/ast';
import { checkFunction, type CalleeEntry } from '../../src/frontend/subset.ts';
import { capabilitiesOf, isType, type CapabilityId } from '../../src/frontend/capabilities.ts';
import { crashesCompiler } from '../../src/frontend/precheck.ts';
import { loadSchema, parseJson } from '../../src/json.ts';
import type { ValueType } from '../../src/values.ts';
import { ALL_CAPABILITIES } from './helpers/gates.ts';
import { at, checked, project } from './helpers/loops.ts';
import { check as run } from './helpers/project.ts';

// The table under "Rule coverage": rule ID, syntax, true case, false case.
const COVERAGE: [string, string | null, string, string][] = [
  ['literal-bigint', null, 'true-sign', 'false-remainder-sign'],
  ['literal-boolean', null, 'true-boolean-literal', 'false-boolean-literal'],
  ['not', '!', 'true-negated-and', 'false-negated-and'],
  ['and', '&&', 'true-clamp', 'false-negated-and'],
  ['or', '||', 'true-clamp', 'false-or-as-and'],
  ['conditional', null, 'true-abs', 'false-abs-positive'],
  ['conditional-boolean', null, 't262-true-conditional-boolean', 'false-boolean-literal'],
  ['negate', '-', 'true-abs', 'false-one-branch'],
  ['add', '+', 'true-assigned-parameter', 'false-assigned-parameter'],
  ['subtract', '-', 'true-negative-divisor', 'false-subtract'],
  ['multiply', '*', 'true-division-signs', 'false-division-floor'],
  ['divide', '/', 'true-negative-divisor', 'false-division-floor'],
  ['remainder', '%', 'true-remainder-signs', 'false-remainder-sign'],
  ['less', '<', 'true-min', 'false-min-swapped'],
  ['less-equal', '<=', 'true-min', 'false-min-swapped'],
  ['greater', '>', 'true-sign', 'false-abs-positive'],
  ['greater-equal', '>=', 'true-abs', 'false-subtract'],
  ['equal', '===', 'true-shadow', 'false-assigned-parameter'],
  ['equal-boolean', '===', 't262-true-equality-boolean', 'false-or-as-and'],
  ['not-equal', '!==', 'true-short-circuit', 'false-not-equal'],
  ['not-equal-boolean', '!==', 't262-true-equality-boolean', 'false-heap-boolean-write'],
  ['declare', null, 'true-shadow', 'false-dropped-assignment'],
  ['declare-boolean', null, 't262-true-block-const', 'false-heap-boolean-write'],
  ['declare-number', null, 't262-true-block-const', 'false-number-discount'],
  ['declare-record', null, 'true-heap-local-alias', 'false-heap-old'],
  ['assign', null, 'true-assigned-parameter', 'false-dropped-assignment'],
  ['assign-boolean', null, 't262-true-assignment', 'false-heap-boolean-write'],
  ['assign-number', null, 't262-true-assignment', 'false-number-discount'],
  ['assign-record', null, 'true-heap-reassigned-parameter', 'false-heap-fresh-write'],
  ['block', null, 'true-shadow', 'false-inner-variable'],
  ['if', null, 'true-clamp', 'false-clamp-unordered'],
  ['return', null, 'true-sign', 'false-early-return'],
  ['return-boolean', null, 'true-short-circuit', 'false-or-as-and'],
  ['return-number', null, 'true-number-abs', 'false-number-abs-nan'],
  ['literal-number', null, 'true-number-literals', 'false-number-decimal-sum'],
  ['conditional-number', null, 'true-number-abs', 'false-number-abs-nan'],
  ['negate-number', '-', 'true-number-negative-zero', 'false-number-negate-zero'],
  ['add-number', '+', 'true-number-decimal-sum', 'false-number-increment'],
  ['subtract-number', '-', 'true-number-subnormal', 'false-number-subtract-self'],
  ['multiply-number', '*', 'true-number-square', 'false-number-overflow'],
  ['divide-number', '/', 'true-number-zero-sign', 'false-number-underflow'],
  ['less-number', '<', 'true-number-nan', 'false-number-not-less'],
  ['less-equal-number', '<=', 'true-number-clamp', 'false-number-less-equal'],
  ['greater-number', '>', 'true-number-max', 'false-number-max-swapped'],
  ['greater-equal-number', '>=', 'true-number-infinity', 'false-number-not-less'],
  ['equal-number', '===', 'true-number-nan-value', 'false-number-self-equal'],
  ['not-equal-number', '!==', 'true-number-nan', 'false-number-not-equal'],
  ['read-field', null, 'true-heap-update', 'false-heap-undeclared-read'],
  ['read-field-boolean', null, 'true-heap-two-fields', 'false-heap-boolean-write'],
  ['read-field-number', null, 'true-heap-number-frame', 'false-heap-zero-sign'],
  ['equal-record', '===', 'true-heap-guarded-read', 'false-heap-allocate-same'],
  ['not-equal-record', '!==', 'true-heap-fresh-identity', 'false-heap-distinct'],
  ['conditional-record', null, 'true-heap-conditional', 'false-heap-conditional'],
  ['write-field', null, 'true-heap-swap', 'false-heap-write-reader'],
  ['write-field-boolean', null, 'true-heap-boolean-write', 'false-heap-boolean-write'],
  ['write-field-number', null, 'true-heap-number-frame', 'false-heap-zero-sign'],
  ['allocate-record', null, 'true-heap-allocate', 'false-heap-allocate-same'],
  ['initial-field', null, 'true-heap-allocate', 'false-heap-allocate-same'],
  ['initial-field-boolean', null, 't262-true-heap-literal', 'false-heap-initial-boolean'],
  ['initial-field-number', null, 't262-true-heap-literal', 't262-false-heap-equality'],
  ['while', null, 'true-loop-while', 'false-loop-off-by-one'],
  ['for', null, 'true-loop-for', 'false-loop-sum'],
  ['call', null, 'true-call-alias', 'false-call-alias'],
  ['call-boolean', null, 't262-true-call-results', 'false-call-boolean'],
  ['call-number', null, 'true-call-number', 'false-call-number'],
  ['argument', null, 'true-call-alias', 'false-call-alias'],
  ['argument-boolean', null, 'true-call-flag', 'false-call-boolean'],
  ['argument-number', null, 'true-call-number', 'false-call-number'],
  ['argument-record', null, 'true-call-alias', 'false-call-alias'],
  ['import-function', null, 'true-call-import', 'false-call-import'],
  ['increment', '++', 'true-update-alias', 'false-update-alias'],
  ['increment-number', '++', 'true-update-number', 'false-update-number'],
  ['decrement', '--', 'true-update-countdown', 'false-update-integer-tokens'],
  ['decrement-number', '--', 'true-update-tokens', 'false-update-number-tokens'],
  ['add-assign', '+=', 'true-update-loop', 'false-update-loop'],
  ['add-assign-number', '+=', 'true-update-tokens', 'false-update-number-tokens'],
  ['subtract-assign', '-=', 'true-update-tokens', 'false-update-integer-tokens'],
  ['subtract-assign-number', '-=', 'true-update-number', 'false-update-number-tokens'],
  ['multiply-assign', '*=', 'true-update-division', 'false-update-integer-tokens'],
  ['multiply-assign-number', '*=', 'true-update-number', 'false-update-number-tokens'],
  ['divide-assign', '/=', 'true-update-division', 'false-update-division'],
  ['divide-assign-number', '/=', 'true-update-number', 'false-update-number-tokens'],
  ['remainder-assign', '%=', 'true-update-division', 'false-update-integer-tokens'],
  ['and-assign', '&&=', 'true-update-logical', 'false-update-logical'],
  ['or-assign', '||=', 'true-update-logical', 'false-update-logical'],
  ['literal-string', null, 'true-string-flow', 'false-string-flow'],
  ['equal-string', '===', 'true-string-flow', 'false-string-flow'],
  ['not-equal-string', '!==', 'true-string-flow', 'false-string-flow'],
  ['conditional-string', null, 'true-string-flow', 'false-string-flow'],
  ['declare-string', null, 'true-string-flow', 'false-string-flow'],
  ['assign-string', null, 'true-string-flow', 'false-string-flow'],
  ['return-string', null, 'true-string-flow', 'false-string-flow'],
  ['call-string', null, 'true-string-call', 'false-string-call'],
  ['read-field-string', null, 'true-string-call', 'false-string-call'],
  ['write-field-string', null, 'true-string-call', 'false-string-call'],
  ['literal-null', null, 'true-tagged-flow', 'false-tagged-flow'],
  ['literal-undefined', null, 'true-tagged-flow', 'false-tagged-flow'],
  ['equal-tagged', '===', 'true-tagged-flow', 'false-tagged-flow'],
  ['not-equal-tagged', '!==', 'true-tagged-flow', 'false-tagged-flow'],
  ['conditional-tagged', null, 'true-tagged-flow', 'false-tagged-flow'],
  ['declare-tagged', null, 'true-tagged-flow', 'false-tagged-flow'],
  ['assign-tagged', null, 'true-tagged-flow', 'false-tagged-flow'],
  ['return-tagged', null, 'true-tagged-flow', 'false-tagged-flow'],
  ['call-tagged', null, 'true-tagged-flow', 'false-tagged-flow'],
  ['wrap-tagged', null, 'true-tagged-flow', 'false-tagged-flow'],
  ['narrow', null, 'true-tagged-undefined', 'false-tagged-narrow'],
  ['argument-string', null, 'true-string-call', 'false-string-call'],
  ['argument-tagged', null, 'true-tagged-flow', 'false-tagged-flow'],
  ['initial-field-string', null, 'true-string-call', 'false-string-call'],
  ['initial-field-tagged', null, 'true-tagged-field', 'false-tagged-field'],
  ['length-string', null, 'true-string-length', 'false-string-length'],
  ['add-string', '+', 'true-string-concat', 'false-string-concat'],
  ['add-assign-string', '+=', 'true-string-concat', 'false-string-concat'],
  ['read-field-tagged', null, 'true-tagged-field', 'false-tagged-field'],
  ['write-field-tagged', null, 'true-tagged-field', 'false-tagged-field'],
  ['inferred-result-bigint', null, 'true-inferred-result', 'false-inferred-result'],
  ['inferred-result-boolean', null, 'true-inferred-result', 'false-inferred-result'],
  ['inferred-result-number', null, 'true-inferred-result', 'false-inferred-result'],
  ['inferred-result-string', null, 'true-inferred-result', 'false-inferred-result'],
  ['math-abs-number', 'Math.abs', 'true-math-abs-sign', 'false-math-abs'],
  ['math-sqrt-number', 'Math.sqrt', 'true-math-sqrt-constant', 'false-math-sqrt'],
  ['math-floor-number', 'Math.floor', 'true-math-rounding', 'false-math-floor'],
  ['math-ceil-number', 'Math.ceil', 'true-math-rounding', 'false-math-ceil'],
  ['math-trunc-number', 'Math.trunc', 'true-math-rounding', 'false-math-trunc'],
  ['math-round-number', 'Math.round', 'true-math-rounding', 'false-math-round'],
  ['math-sign-number', 'Math.sign', 'true-math-abs-sign', 'false-math-sign'],
  ['math-max-number', 'Math.max', 'true-math-max-min', 'false-math-max'],
  ['math-min-number', 'Math.min', 'true-math-max-min', 'false-math-min'],
  ['math-constant-number', 'Math.constant', 'true-math-sqrt-constant', 'false-math-constant'],
  ['constant-bigint', null, 'true-constant-own', 'false-constant-own'],
  ['constant-boolean', null, 'true-constant-own', 'false-constant-imported'],
  ['constant-number', null, 'true-constant-own', 'false-constant-imported'],
  ['constant-string', null, 'true-constant-own', 'false-constant-imported'],
  ['constant-null', null, 'true-constant-own', 'false-constant-nullish'],
  ['constant-undefined', null, 'true-constant-own', 'false-constant-nullish'],
];
// The rules that no signature selects: those of the statements, fields written, literals of objects and calls.
const STATEMENT_RULES = ['declare', 'declare-boolean', 'declare-number', 'declare-record', 'assign', 'assign-boolean', 'assign-number',
  'assign-record', 'block', 'if', 'return', 'return-boolean', 'return-number', 'write-field', 'write-field-boolean', 'write-field-number',
  'allocate-record', 'initial-field', 'initial-field-boolean', 'initial-field-number', 'while', 'for', 'call', 'call-boolean', 'call-number',
  'argument', 'argument-boolean', 'argument-number', 'argument-record', 'import-function',
  'increment', 'increment-number', 'decrement', 'decrement-number', 'add-assign', 'add-assign-number', 'subtract-assign', 'subtract-assign-number', 'multiply-assign', 'multiply-assign-number', 'divide-assign', 'divide-assign-number', 'remainder-assign', 'and-assign', 'or-assign',
  'constant-bigint', 'constant-boolean', 'constant-number', 'constant-string', 'constant-null', 'constant-undefined',
  'inferred-result-bigint', 'inferred-result-boolean', 'inferred-result-number', 'inferred-result-string', 'math-constant-number',
  'declare-string', 'assign-string', 'return-string', 'call-string', 'write-field-string', 'literal-null',
  'literal-undefined', 'equal-tagged', 'not-equal-tagged', 'conditional-tagged', 'declare-tagged', 'assign-tagged',
  'return-tagged', 'call-tagged', 'wrap-tagged', 'narrow', 'argument-string', 'argument-tagged',
  'initial-field-string', 'initial-field-tagged', 'add-assign-string', 'write-field-tagged'];

interface Rule {
  id: string; syntax: string | null; ecmascript: string; viper: string | null; helper: string | null;
  representation: string | null;
  signatures: { operands: string[]; result: string }[];
  cases: { true: string[]; false: string[] };
}

const rulesFile = () => parseJson<{ rules: Rule[] }>(
  readFileSync(new URL('../../semantics/rules.json', import.meta.url)),
  { maxBytes: 1 << 20, validate: loadSchema('rules') },
);

// SPEC-DRAFT section 5: separate capability IDs for the operand representation. The representation of a
// signature is that of the value it works on: the operands of an operator, and else the result. The bare ID
// is that of bigint where a construct has more than one representation.
function representationProblems(rules: Rule[]): string[] {
  return rules.flatMap(({ id, syntax, representation, signatures }) => {
    const others = signatures.map((s) => {
      if (id === 'forall' || id === 'exists') return null;
      if (representation === 'array') {
        const arrayType = id === 'conditional-array' ? s.operands[1] : s.operands.find((of) => of.endsWith('[]'));
        return arrayType === undefined ? s.result : 'array';
      }
      const of = syntax === null && id !== 'length-string' ? s.result : s.operands[0]!;
      // Number builtins accept nullable numbers and still operate on the number representation.
      if (id.startsWith('number-is-') && of === 'number?') return 'number';
      // Other nullable values use the tagged representation.
      return of.endsWith('?') ? 'tagged' : of;
    }).filter((of) => of !== null && of !== representation);
    const elementSuffix = /^((?:read|write|initial)-element)(?:-(bigint|boolean|number|string))?$/.exec(id);
    const elementType = elementSuffix ? (elementSuffix[2] ?? 'bigint') : undefined;
    const signatureElementTypes = elementSuffix ? signatures.flatMap((signature) => id.startsWith('read-element')
      ? [signature.result] : signature.operands.filter((of) => of.endsWith('[]')).map((of) => of.slice(0, -2))) : [];
    const suffix = elementSuffix ? undefined : /-(bigint|boolean|number|string|tagged|record)$/.exec(id)?.[1];
    const base = !elementSuffix && rules.some((other) => other.id.startsWith(`${id}-`) && /^-(boolean|number|string|tagged|record)$/.test(other.id.slice(id.length)));
    return [
      ...others.map((of) => `${id}: a signature on ${of}, not on ${representation}`),
      ...(suffix !== undefined && suffix !== representation ? [`${id}: the representation is ${representation}`] : []),
      ...(elementType !== undefined && signatureElementTypes.some((of) => of !== elementType)
        ? [`${id}: a signature element is not on ${elementType}`] : []),
      ...(base && representation !== 'bigint' ? [`${id}: the bare ID is that of bigint`] : []),
    ];
  });
}

test('each rule ID has one operand representation', () => {
  const { rules } = rulesFile();
  assert.deepEqual(representationProblems(rules), []);
  const changed = (id: string, change: (rule: Rule) => Partial<Rule>) =>
    representationProblems(rules.map((rule) => (rule.id === id ? { ...rule, ...change(rule) } : rule)));
  const two = changed('equal', (rule) =>
    ({ signatures: [...rule.signatures, { operands: ['boolean', 'boolean'], result: 'boolean' }] }));
  assert.deepEqual(two, ['equal: a signature on boolean, not on bigint']);
  assert.deepEqual(changed('declare-number', () => ({ representation: 'bigint' })), ['declare-number: the representation is bigint']);
  assert.deepEqual(changed('return', () => ({ representation: 'number' })), ['return: the bare ID is that of bigint']);
});

// SPEC-DRAFT section 5: a rule needs the capability of its representation. Those listed here need another one.
const HEAP = ['heap.record', 'a field of an object: the object needs the capability of records, and the type of the value its own'] as const;
const CALL = ['call.closed', 'a call or an argument: the construct is that of calls, and the type of the value needs its own'] as const;
const MATH = ['scalar.math', 'a function or constant of Math: the construct has its own capability'] as const;
const INFERRED = ['function.inferred-result', 'a result type that is not written: the construct has its own capability'] as const;
const CONSTANT = ['module.constant', 'a name of a module constant: the construct has its own capability'] as const;
const OTHER_CAPABILITY: Record<string, readonly [capability: string, reason: string]> = {
  'read-field': HEAP, 'read-field-boolean': HEAP, 'read-field-number': HEAP,
  'write-field': HEAP, 'write-field-boolean': HEAP, 'write-field-number': HEAP,
  'initial-field': HEAP, 'initial-field-boolean': HEAP, 'initial-field-number': HEAP,
  call: CALL, 'call-boolean': CALL, 'call-number': CALL,
  argument: CALL, 'argument-boolean': CALL, 'argument-number': CALL, 'argument-record': CALL,
  'import-function': CALL,
  'constant-bigint': CONSTANT,
  'constant-boolean': CONSTANT,
  'constant-number': CONSTANT,
  'constant-string': CONSTANT,
  'constant-null': CONSTANT,
  'constant-undefined': CONSTANT,
  'inferred-result-bigint': INFERRED,
  'inferred-result-boolean': INFERRED,
  'inferred-result-number': INFERRED,
  'inferred-result-string': INFERRED,
  'math-abs-number': MATH,
  'math-sqrt-number': MATH,
  'math-floor-number': MATH,
  'math-ceil-number': MATH,
  'math-trunc-number': MATH,
  'math-round-number': MATH,
  'math-sign-number': MATH,
  'math-max-number': MATH,
  'math-min-number': MATH,
  'math-constant-number': MATH,
  'read-field-string': HEAP, 'write-field-string': HEAP, 'initial-field-string': HEAP,
  'read-field-tagged': HEAP, 'write-field-tagged': HEAP, 'initial-field-tagged': HEAP,
  'call-string': CALL, 'call-tagged': CALL, 'argument-string': CALL, 'argument-tagged': CALL,
  block: ['scalar.bool', 'no value: it belongs to the first capability, with the other statement of every program, if'],
  if: ['scalar.bool', 'no value of its own: its condition is a boolean'],
  while: ['control.loop', 'no value: the construct is that of loops'],
  for: ['control.loop', 'no value: the construct is that of loops'],
};

test('each rule ID needs the capability of its representation, or is listed with its reason', () => {
  const OF: Record<string, string> = { bigint: 'scalar.bigint', boolean: 'scalar.bool', number: 'scalar.number', string: 'scalar.string', tagged: 'scalar.tagged', record: 'heap.record' };
  const { rules } = rulesFile();
  const found = COVERAGE.map(([id]) => {
    const { representation } = rules.find((rule) => rule.id === id)!;
    return [id, capabilitiesOf([id], []).capabilities.join(), OTHER_CAPABILITY[id]?.[0] ?? OF[representation ?? '']];
  });
  assert.deepEqual(found.filter(([, has, wanted]) => has !== wanted), []);
  // No name of the list is left over, and none is listed that agrees with its representation anyway.
  for (const [id, [capability, reason]] of Object.entries(OTHER_CAPABILITY)) {
    const rule = rules.find((one) => one.id === id);
    assert.ok(rule && reason && OF[rule.representation ?? ''] !== capability, id);
  }
});

test('rules.json has the rules of the coverage table, with their cases and forms', () => {
  const { rules } = rulesFile();
  // Candidate rules can move from rules-closed to rules after promotion; the published baseline
  // remains exact either way.
  assert.deepEqual(rules.map((r) => r.id).filter((id) => !QUALIFICATION_RULES.includes(id)), COVERAGE.map(([id]) => id));
  for (const [id, syntax, yes, no] of COVERAGE) {
    const rule = rules.find((r) => r.id === id)!;
    assert.equal(rule.syntax, syntax, id);
    assert.ok(rule.cases.true.includes(yes), `${id} ${yes}`);
    assert.ok(rule.cases.false.includes(no), `${id} ${no}`);
    const statement = STATEMENT_RULES.includes(id);
    assert.equal(rule.viper === null, statement, id);
    assert.equal(rule.signatures.length === 0, statement, id);
    const math = /^math-(trunc|round|sign|max|min)-number$/.exec(id)?.[1];
    assert.equal(rule.helper, id === 'divide' ? 'js_bigint_div' : id === 'remainder' ? 'js_bigint_mod' : math ? `js_math_${math}` : null, id);
  }
});

const api = new API({ cwd: tmpdir(), runExternalCode: false });
after(() => api.close());

const SYMBOL_QUESTIONS = ['getSymbolAtLocation', 'getAliasedSymbol', 'getShorthandAssignmentValueSymbol', 'getExportsOfModule', 'resolveName'];

// Type errors are left in: project.ts stops on them, and the check must not rely on that.
async function check(
  source: string,
  contract: Parameters<typeof checkFunction>[3] = { effects: [], invariants: [] },
  { files = {}, wrap = (fn: FunctionDeclaration) => fn, asked = [], printsSeparatedLiterals = false, problem, arrays = false }: {
    files?: Record<string, string>; wrap?: (fn: FunctionDeclaration) => FunctionDeclaration;
    asked?: string[]; printsSeparatedLiterals?: boolean; problem?: string; arrays?: boolean;
  } = {},
) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'viper-ts-subset-')));
  try {
    const config = join(dir, 'tsconfig.json');
    writeFileSync(config, '{"compilerOptions":{"strict":true,"target":"es2022","module":"es2022"},"files":["a.ts"]}');
    writeFileSync(join(dir, 'a.ts'), source);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    const snapshot = await api.createSnapshot({ openProjects: [config] });
    const { program, checker } = snapshot.getConfiguredProject(config)!;
    const file = (await program.getSourceFile(join(dir, 'a.ts')))!;
    const fn = file.statements.find((s) => s.kind === SyntaxKind.FunctionDeclaration) as FunctionDeclaration;
    // A stand-in that notes each question. A question about a type would make the client convert
    // literal types, so only symbols may be asked for.
    const spy = new Proxy(checker, {
      get(target, property) {
        const value: unknown = Reflect.get(target, property, target);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          asked.push(String(property));
          return value.apply(target, args);
        };
      },
    });
    const readable = (path: string) => !crashesCompiler(readFileSync(path, 'utf8'));
    const callees = new Map<CallExpression, { problem: string }>();
    if (problem) {
      const visit = (node: Node): void => {
        if (node.kind === SyntaxKind.CallExpression) callees.set(node as CallExpression, { problem });
        node.forEachChild(visit);
      };
      visit(fn);
    }
    const found = await checkFunction(file, wrap(fn), spy, contract,
      { readable, printsSeparatedLiterals, runsAsScript: false, runsAsCommonJs: async () => false, packageOf: () => undefined }, callees,
      { arrays });
    assert.deepEqual(asked.filter((name) => !SYMBOL_QUESTIONS.includes(name)), [], source.slice(0, 200));
    return found;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const LIMIT = { timeout: 600_000 };
// A function of two bigint parameters.
const fn = (body: string, result = 'bigint') => `export function f(x: bigint, y: bigint): ${result} {\n${body}\n}\n`;

async function accepted(source: string) {
  const found = await check(source);
  assert.deepEqual(found.rejections, [], source);
  assert.equal(found.reasonCode, null);
  return found;
}

async function rejected(source: string, reasonCode: string) {
  const found = await check(source);
  assert.equal(found.reasonCode, reasonCode, `${source}: ${JSON.stringify(found.rejections)}`);
  return found;
}

const ACCEPTED: Record<string, string> = {
  abs: 'export function abs(x: bigint): bigint {\n  return x < 0n ? -x : x;\n}\n',
  'without export': 'function f(x: boolean): boolean { return x; }',
  'no parameters': 'function f(): bigint { return 0n; }',
  literals: fn('const a = 1_000n, b = 0x1Fn, c = 0o7n, d = 0b1n; return a + b + c + d;'),
  'boolean literals': fn('return true || false;', 'boolean'),
  'not, and, or': fn('return !(x < y) && (x > y || x <= y || x >= y);', 'boolean'),
  arithmetic: fn('return -(x + y - x * y / x % y);'),
  equality: fn('return (x === y) !== (x !== y) && true === false;', 'boolean'),
  'const and let': fn('const a = x; let b = y, c = a; b = c; return b;'),
  'two declarators': fn('const a = 1n, b = a; return b;'),
  'written types': fn('const a: bigint = x; let b: boolean = true; return b ? a : y;'),
  'assigned parameter': fn('x = x + 1n; return x;'),
  'blocks and shadowing': fn('const a = x; { const a = true; if (a) {} } { let b = a; b = y; } return a;'),
  'if and early return': fn('if (x > y) { return x; } else if (x === y) return y; else { return 0n; }'),
  'if without else': fn('if (x > y) return x; return y;'),
  'parentheses': fn('return (((x)) + (y));'),
  'comments': '// before\n/** doc */\nexport function f(x: bigint /* c */): bigint /* d */ { /* e */ return x; // g\n}\n',
  'type alias': 'type Big = bigint; type Bit = boolean;\nexport function f(x: Big, p: Bit): Big { const q: Bit = p; return q ? x : -x; }',
  'narrowed variable': fn('let v: boolean = true; if (v) { v = false; } return v;', 'boolean'),
};

// The statements, fields and calls have no signature: the check of the source picks the ID by the type.
test('a declaration, an assignment, a return and a field have the rule of the type of their value', LIMIT, async () => {
  const num = 'interface N { n: number }\nexport function f(a: N, x: number): number { let y = x; y = a.n; a.n = y; return y; }';
  assert.deepEqual((await check(num, { effects: [{ root: 'a', field: 'n' }], invariants: [] })).rules,
    ['assign-number', 'declare-number', 'read-field-number', 'return-number', 'write-field-number']);
  const bool = 'interface B { p: boolean }\nexport function f(a: B, q: boolean): boolean { let r = q; r = a.p; a.p = r; return r === q ? r : q; }';
  assert.deepEqual((await check(bool, { effects: [{ root: 'a', field: 'p' }], invariants: [] })).rules,
    ['assign-boolean', 'conditional-boolean', 'declare-boolean', 'equal-boolean', 'read-field-boolean', 'return-boolean',
      'write-field-boolean']);
  const record = 'interface C { n: bigint }\nexport function f(a: C, b: C): bigint { let c = a; c = b; return c.n; }';
  assert.deepEqual((await check(record)).rules, ['assign-record', 'declare-record', 'read-field', 'return']);
});

// Passing an argument and setting an initial field are operations of their own.
test('an argument and an initial field have the rule of the type of their value', LIMIT, async (t) => {
  const G = 'export function g(x: bigint, p: boolean, n: number, c: C): bigint { return x; }\n';
  const C = 'interface C { n: bigint }\n';
  const call = await checked(t, `${C}${G}export function f(x: bigint, p: boolean, n: number, c: C): bigint { return g(x, p, n, c); }\n`);
  assert.deepEqual(call.rejections, []);
  assert.deepEqual(call.rules,
    ['argument', 'argument-boolean', 'argument-number', 'argument-record', 'call', 'return']);
  const none = await checked(t, `export function g(): bigint { return 1n; }\nexport function f(): bigint { return g(); }\n`);
  assert.deepEqual(none.rules, ['call', 'return']);
  const literal = await checked(t, 'export function f(x: bigint, p: boolean, n: number): bigint { const c = { x, p, n }; return c.x; }\n');
  assert.deepEqual(literal.rejections, []);
  assert.deepEqual(literal.rules,
    ['allocate-record', 'declare-record', 'initial-field', 'initial-field-boolean', 'initial-field-number', 'read-field', 'return']);
});

// ++, --, += and the others are tokens of their own (SPEC-DRAFT section 5), beside the operator and the write.
test('an update has the rule of its token and of the type of its target', LIMIT, async () => {
  const rulesOf = async (source: string) => (await accepted(source)).rules.filter((id) => /^(increment|decrement|[a-z]+-assign)/.test(id));
  assert.deepEqual(await rulesOf('export function f(x: bigint): bigint { x++; ++x; x--; x += 1n; x -= 1n; x *= x; x /= 2n; x %= 3n; return x; }'),
    ['add-assign', 'decrement', 'divide-assign', 'increment', 'multiply-assign', 'remainder-assign', 'subtract-assign']);
  assert.deepEqual(await rulesOf('export function f(x: number): number { ++x; --x; x += 1; x -= 1; x *= x; x /= 2; return x; }'),
    ['add-assign-number', 'decrement-number', 'divide-assign-number', 'increment-number', 'multiply-assign-number', 'subtract-assign-number']);
  assert.deepEqual(await rulesOf('export function f(p: boolean): boolean { p &&= p; p ||= p; return p; }'), ['and-assign', 'or-assign']);
  assert.deepEqual(await rulesOf('export function f(x: bigint): bigint { x = x + 1n; return x; }'), []);
});

// A rule of one representation asks for no capability of another.
test('a declaration, an assignment and a return of a number or a record need the capability of that type', LIMIT, async () => {
  for (const [id, capability] of [['declare-number', 'scalar.number'], ['assign-number', 'scalar.number'],
    ['return-number', 'scalar.number'], ['declare-record', 'heap.record'], ['assign-record', 'heap.record']] as const) {
    assert.deepEqual(capabilitiesOf([id], []).capabilities, [capability], id);
  }
  const found = await accepted('export function f(x: number): number { let y = x; y = x; return y; }');
  assert.deepEqual(capabilitiesOf(found.rules, ['number']).capabilities, ['scalar.number']);
});

// A function is read when the set of open gates has each capability that its rules and its types need. The sets
// are stated here, so that nothing depends on the gates of semantics/qualification.json.
test('with one gate closed at a time, a function is read unless it needs that capability', LIMIT, async () => {
  const body = 'let y = x; y = x; return y;';
  const sources = {
    bigint: `export function f(x: bigint): bigint { ${body} }`,
    boolean: `export function f(x: boolean): boolean { ${body} }`,
    number: `export function f(x: number): number { ${body} }`,
    record: 'interface C { v: bigint }\nexport function f(a: C, b: C): bigint { let c = a; c = b; return c.v; }',
    string: `export function f(x: string): string { ${body} }`,
    tagged: `export function f(x: boolean | null): boolean | null { ${body} }`,
  };
  const needs = await Promise.all(Object.entries(sources).map(async ([name, source]) => {
    const found = await accepted(source);
    return [name, capabilitiesOf(found.rules, [...found.places.keys()].filter(isType)).capabilities] as const;
  }));
  const read = (open: ReadonlySet<CapabilityId>) => needs.filter(([, wanted]) => wanted.every((id) => open.has(id))).map(([name]) => name);
  const every = ['bigint', 'boolean', 'number', 'record', 'string', 'tagged'];
  assert.deepEqual(read(ALL_CAPABILITIES), every);
  const without: Record<CapabilityId, string[]> = {
    'scalar.bool': ['bigint', 'number', 'record', 'string'],
    'scalar.bigint': ['boolean', 'number', 'string', 'tagged'],
    'scalar.number': ['bigint', 'boolean', 'record', 'string', 'tagged'],
    'scalar.string': ['bigint', 'boolean', 'number', 'record', 'tagged'],
    'scalar.tagged': ['bigint', 'boolean', 'number', 'record', 'string'],
    'heap.record': ['bigint', 'boolean', 'number', 'string', 'tagged'],
    'control.loop': every,
    'scalar.math': every,
    'function.inferred-result': every,
    'module.constant': every,
    'function.value': every,
    'scalar.builtins': every,
    'call.closed': every,
    'scalar.number-bits': every,
    'scalar.number-shift': every,
    'scalar.bigint-bits': every,
    'scalar.number-remainder': every,
    'scalar.bigint-power': every,
    'heap.array': every,
    'heap.array.tagged': every,
    'heap.array.record': every,
    'contract.quantifier': every,
  };
  assert.deepEqual(Object.keys(without).sort(), [...ALL_CAPABILITIES].sort());
  for (const [closed, names] of Object.entries(without)) {
    assert.deepEqual(read(new Set([...ALL_CAPABILITIES].filter((id) => id !== closed))), names, `${closed} closed`);
  }
});

for (const [name, source] of Object.entries(ACCEPTED)) {
  test(`accepted: ${name}`, LIMIT, async () => { await accepted(source); });
}

test('gives the rules that the function uses, sorted, and its signature', LIMIT, async () => {
  const found = await accepted('export function abs(x: bigint): bigint { return x < 0n ? -x : x; }');
  assert.deepEqual(found.rules, ['conditional', 'less', 'literal-bigint', 'negate', 'return']);
  assert.deepEqual(found.parameters, [{ name: 'x', type: 'bigint' }]);
  assert.equal(found.returnType, 'bigint');
  const all = await accepted(fn('let a = x; { a = y; } if (a > 0n) { return a; } else { return -a; }'));
  assert.deepEqual(all.rules, ['assign', 'block', 'declare', 'greater', 'if', 'literal-bigint', 'negate', 'return']);
});

// Each one is UNSUPPORTED_SYNTAX.
const SYNTAX: Record<string, string> = {
  declare: 'declare function f(x: bigint): bigint;',
  async: 'async function f(x: bigint): bigint { return x; }',
  generator: 'function* f(x: bigint): bigint { return x; }',
  'type parameters': 'function f<T>(x: bigint): bigint { return x; }',
  'no body': 'export function f(x: bigint): bigint;',
  'default parameter': 'function f(x: bigint = 1n): bigint { return x; }',
  'rest parameter': 'function f(...x: bigint[]): bigint { return 0n; }',
  'this parameter': 'function f(this: bigint, x: bigint): bigint { return x; }',
  'binding pattern': 'function f({ x }: { x: bigint }): bigint { return 0n; }',
  'parameter property': 'function f(public x: bigint): bigint { return x; }',
  'parameter decorator': 'function f(@dec x: bigint): bigint { return x; }',
  'a parameter named arguments': 'function f(arguments: bigint): bigint { return arguments; }',
  'a variable named arguments': fn('const arguments = x; return x;'),
  var: fn('var a = x; return a;'),
  using: fn('using a = x; return x;'),
  'a parameter named await': 'export function f(await: bigint): bigint { return await; }',
  'a variable named await': fn('const await = x; return await;'),
  'await using': fn('await using a = null; return x;'),
  'declare variable': fn('declare const a: bigint; return x;'),
  'export variable': fn('export const a = x; return x;'),
  'destructured variable': fn('const [a] = [x]; return x;'),
  'definite assignment': fn('let a!: bigint = x; return x;'),
  'declaration as if branch': fn('if (true) const a = x; return x;'),
  'declaration twice': fn('const a = x; const a = y; return a;'),
  'parameter declared again': fn('const x = y; return y;'),
  'empty statement': fn('; return x;'),
  'expression statement': fn('x + y; return x;'),
  'directive': fn('"use strict"; return x;'),
  'parenthesized assignment': fn('(x = y); return x;'),
  'parenthesized target': fn('(x) = y; return x;'),
  'assignment in expression': fn('return x = y;'),
  'assignment in condition': fn('if (x = y) return x; return y;'),
  'comma': fn('return (x, y);'),
  'unary plus': fn('return +x;'),
  increment: fn('return ++x;'),
  typeof: fn('return typeof x;'),
  'nullish coalescing': fn('return x ?? y;'),
  'bitwise and': fn('return x & y;'),
  'bitwise or': fn('return x | y;'),
  'type assertion': fn('return x as bigint;'),
  'angle assertion': fn('return <bigint>x;'),
  satisfies: fn('return x satisfies bigint;'),
  'non-null': fn('return x!;'),
  'element access': fn('return x[0n];'),
  object: fn('return { x };'),
  array: fn('return [x];'),
  arrow: fn('return () => x;'),
  'function expression': fn('return function () { return x; };'),
  'nested function': fn('function g() {} return x;'),
  class: fn('class C {} return x;'),
  'type alias in body': fn('type T = bigint; return x;'),
  'interface in body': fn('interface T {} return x;'),
  enum: fn('enum E {} return x;'),
  template: fn('return `a`;'),
  regex: fn('return /a/;'),
  this: fn('return this;'),
  new: fn('return new f();'),
  await: fn('return await x;'),
  for: fn('for (;;) {} return x;'),
  'for of': fn('for (const a of []) {} return x;'),
  'do': fn('do {} while (true); return x;'),
  throw: fn('throw x;'),
  try: fn('try { return x; } finally {}'),
  break: fn('break; return x;'),
  continue: fn('continue; return x;'),
  debugger: fn('debugger; return x;'),
  with: fn('with (x) {} return x;'),
  'import meta': fn('return import.meta;'),
  'dynamic import': fn('return import("x");'),
};

for (const [name, source] of Object.entries(SYNTAX)) {
  test(`rejected syntax: ${name}`, LIMIT, async () => { await rejected(source, 'UNSUPPORTED_SYNTAX'); });
}

// A function of two number parameters.
const num = (body: string, result = 'number') => `export function f(x: number, y: number): ${result} {\n${body}\n}\n`;

// A function of two records.
const cell = (body: string, result = 'bigint') =>
  `interface Cell { value: bigint; open: boolean }\nexport function f(a: Cell, b: Cell): ${result} {\n${body}\n}\n`;

// Every call of the source has the callee that the rules for names refuse.
async function recursion(source: string) {
  const found = await check(source, undefined, { problem: 'f is on a cycle of calls' });
  assert.equal(found.reasonCode, 'UNSUPPORTED_CALL', JSON.stringify(found.rejections));
  return found;
}

test('a function that calls itself has UNSUPPORTED_CALL, at the name', LIMIT, async () => {
  for (const source of [fn('return f(x, y);'), fn('f(x, y); return x;'), fn('return old(x);')]) {
    const found = await recursion(source);
    assert.deepEqual(found.rejections.map((r) => source.slice(r.range!.start, r.range!.end)),
      [source.includes('old(') ? 'old' : 'f']);
  }
});

// A function of one record with a number.
const numbered = (body: string) => `interface N { n: number }\nexport function f(a: N): number {\n${body}\n}\n`;
const str = (body: string, result = 'string') => `export function f(x: string, y: string): ${result} {\n${body}\n}\n`;
const tagged = (body: string, result = 'bigint | null') => `export function f(x: bigint | null, y: bigint | null): ${result} {\n${body}\n}\n`;
const texts = (body: string) => `interface S { s: string; v: bigint | null }\nexport function f(a: S, b: S): string {\n${body}\n}\n`;

const NEIGHBORS: Record<string, string> = {
  'literal-bigint': fn('return 5;'),
  'literal-boolean': fn('return null;', 'boolean'),
  not: fn('return !x;', 'boolean'),
  and: fn('return x && y;'),
  or: fn('return x || y;'),
  conditional: fn('return x ? x : y;'),
  'conditional-boolean': fn('return x < y ? true : y;', 'boolean'),
  negate: fn('return +x;'),
  add: fn('return x += y;'),
  subtract: fn('return x--;'),
  multiply: fn('return x >>> y;'),
  divide: fn('return x /= y;'),
  remainder: fn('return x %= y;'),
  less: fn('return x < 5;', 'boolean'),
  'less-equal': fn('return x <= 5;', 'boolean'),
  greater: fn('return x > 5;', 'boolean'),
  'greater-equal': fn('return x >= 5;', 'boolean'),
  equal: fn('return x == y;', 'boolean'),
  'equal-boolean': fn('return (x < y) == true;', 'boolean'),
  'not-equal': fn('return x != y;', 'boolean'),
  'not-equal-boolean': fn('return (x < y) != true;', 'boolean'),
  declare: fn('let z: bigint; z = x; return z;'),
  'declare-boolean': fn('let z: boolean; z = true; return z;', 'boolean'),
  'declare-number': num('let z: number; z = x; return z;'),
  'declare-record': cell('const { value } = a; return value;'),
  assign: fn('let a = 0n, b = 0n; a = b = x; return a;'),
  'assign-boolean': fn('let a = true, b = true; a = b = false; return a;', 'boolean'),
  'assign-number': num('let a = 0, b = 0; a = b = x; return a;'),
  'assign-record': cell('let c = a, d = a; c = d = b; return 0n;'),
  block: fn('a: { return x; }'),
  if: fn('switch (x) { default: return x; }'),
  return: fn('return;'),
  'return-boolean': fn('return;', 'boolean'),
  'return-number': num('return;'),
  'literal-number': num('return 9007199254740993.00001;'),
  'conditional-number': num('return x ? x : y;'),
  'negate-number': num('return +x;'),
  'add-number': num('return x + 1n;'),
  'subtract-number': num('return x -= y;'),
  'multiply-number': num('return x ** y;'),
  'divide-number': num('return x / 1n;'),
  'less-number': num('return x < 5n;', 'boolean'),
  'less-equal-number': num('return x <= 5n;', 'boolean'),
  'greater-number': num('return x > 5n;', 'boolean'),
  'greater-equal-number': num('return x >= 5n;', 'boolean'),
  'equal-number': num('return x == y;', 'boolean'),
  'not-equal-number': num('return x != y;', 'boolean'),
  'read-field': cell('return a["value"];'),
  'read-field-boolean': cell('return a["open"];', 'boolean'),
  'read-field-number': numbered('return a["n"];'),
  'write-field': cell('return a.value += 1n;'),
  'write-field-boolean': cell('return a.open ||= true;', 'boolean'),
  'write-field-number': numbered('return a.n += 1;'),
  'allocate-record': cell('const c = { ...a }; return 0n;'),
  'initial-field': cell('const c = { get value() { return 1n; } }; return 0n;'),
  'initial-field-boolean': cell('const c = { open: a }; return 0n;'),
  'initial-field-number': numbered('const c = { n: "1" }; return 0;'),
  // A spread is no argument of a type, also in a call of the function by itself.
  argument: fn('return f(...x, y);'),
  'argument-boolean': fn('return f(x, ...y);', 'boolean'),
  'argument-number': num('return f(x, ...y);'),
  'argument-record': cell('return f({ value: 1n, open: true }, b);'),
  'equal-record': cell('return a == b;', 'boolean'),
  'not-equal-record': cell('return a != b;', 'boolean'),
  'conditional-record': cell('const c = a ? a : b; return 0n;'),
  while: fn('do { x = x - 1n; } while (x > 0n); return x;'),
  for: fn('for (let i = 0n; ; i = i + 1n) { } return 0n;'),
  // A function that calls itself.
  call: fn('return f(x);'),
  // As `call`: a function that calls itself, with a result of the type.
  'call-boolean': fn('return f(x, y);', 'boolean'),
  'call-number': num('return f(x, y);'),
  // An update is refused as a value.
  'increment': fn('return x++;'),
  'increment-number': num('return x++;'),
  'decrement': fn('return x--;'),
  'decrement-number': num('return x--;'),
  'add-assign': fn('return x += y;'),
  'add-assign-number': num('return x += 1;'),
  'subtract-assign': fn('return x -= y;'),
  'subtract-assign-number': num('return x -= 1;'),
  'multiply-assign': fn('return x *= y;'),
  'multiply-assign-number': num('return x *= 1;'),
  'divide-assign': fn('return x /= y;'),
  'divide-assign-number': num('return x /= 1;'),
  'remainder-assign': fn('return x %= y;'),
  'and-assign': cell('return a.open &&= true;', 'boolean'),
  'or-assign': cell('return a.open ||= true;', 'boolean'),
  'import-function': `import * as m from './m.js';\n${fn('return m.count(x);')}`,
};

// Each source is the refused boundary immediately beside a staged rule. Keep the map
// hand-curated: deriving a “neighbor” from a rule declaration would only retest the rule.
interface QualificationNeighbor { source: string; reason: string; at: string; files?: Record<string, string>; arrays?: boolean; problem?: string }
const QUALIFICATION_NEIGHBORS: Record<string, QualificationNeighbor> = {
  'function-value': { source: 'export function f(g: (x: bigint) => bigint): bigint { return 0n; }', reason: 'UNSUPPORTED_TYPE', at: '(x: bigint) => bigint' },
  'default-import': {
    source: `import n from './m.js';\nexport function f(): bigint { return n; }`,
    files: { 'm.ts': 'const n = 5n; export default n;' }, reason: 'UNSUPPORTED_SYNTAX', at: 'n',
  },
  'bit-and-number': { source: num('return x & 1n;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x & 1n' },
  'bit-or-number': { source: num('return x | 1n;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x | 1n' },
  'bit-xor-number': { source: num('return x ^ 1n;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x ^ 1n' },
  'bit-not-number': { source: num('return ~1n;'), reason: 'UNSUPPORTED_TYPE', at: '~1n' },
  'shift-left-number': { source: num('return x << 1n;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x << 1n' },
  'shift-right-number': { source: num('return x >> 1n;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x >> 1n' },
  'shift-right-unsigned-number': { source: num('return x >>> 1n;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x >>> 1n' },
  'bit-and-assign-number': { source: num('x &= 1n; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x &= 1n' },
  'bit-or-assign-number': { source: num('x |= 1n; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x |= 1n' },
  'bit-xor-assign-number': { source: num('x ^= 1n; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x ^= 1n' },
  'shift-left-assign-number': { source: num('x <<= 1n; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x <<= 1n' },
  'shift-right-assign-number': { source: num('x >>= 1n; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x >>= 1n' },
  'shift-right-unsigned-assign-number': { source: num('x >>>= 1n; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x >>>= 1n' },
  'bit-not': { source: fn('return ~1;'), reason: 'UNSUPPORTED_TYPE', at: '~1' },
  'bit-and-mask': { source: fn('return x & 1;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x & 1' },
  'shift-left': { source: fn('return x << 1;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x << 1' },
  'shift-right': { source: fn('return x >> 1;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x >> 1' },
  'bit-and-mask-assign': { source: fn('x &= 1; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x &= 1' },
  'shift-left-assign': { source: fn('x <<= 1; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x <<= 1' },
  'shift-right-assign': { source: fn('x >>= 1; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x >>= 1' },
  'remainder-number': { source: num('return x % 1n;'), reason: 'UNSUPPORTED_TYPE', at: 'x % 1n' },
  'remainder-assign-number': { source: num('x %= 1n; return x;'), reason: 'UNSUPPORTED_TYPE', at: 'x %= 1n' },
  power: { source: num('return x ** y;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x ** y' },
  'power-assign': { source: num('x **= y; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'x **= y' },
  'global-nan': { source: num('return globalThis.NaN;'), reason: 'UNSUPPORTED_SYNTAX', at: 'globalThis.NaN' },
  'global-infinity': { source: num('return globalThis.Infinity;'), reason: 'UNSUPPORTED_SYNTAX', at: 'globalThis.Infinity' },
  'number-is-nan': { source: num('const p = Number["isNaN"]; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'Number["isNaN"]' },
  'number-is-finite': { source: num('const p = Number["isFinite"]; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'Number["isFinite"]' },
  'number-is-integer': { source: num('const p = Number["isInteger"]; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'Number["isInteger"]' },
  'number-is-safe-integer': { source: num('const p = Number["isSafeInteger"]; return x;'), reason: 'UNSUPPORTED_SYNTAX', at: 'Number["isSafeInteger"]' },
  'number-max-safe-integer': { source: num('return Number.MAX_VALUE;'), reason: 'UNSUPPORTED_SYNTAX', at: 'Number.MAX_VALUE' },
  'object-is-bigint': { source: fn('const p = Object["is"]; return true;', 'boolean'), reason: 'UNSUPPORTED_SYNTAX', at: 'Object["is"]' },
  'object-is-boolean': { source: fn('const p = Object["is"]; return true;', 'boolean'), reason: 'UNSUPPORTED_SYNTAX', at: 'Object["is"]' },
  'object-is-number': { source: num('const p = Object["is"]; return true;', 'boolean'), reason: 'UNSUPPORTED_SYNTAX', at: 'Object["is"]' },
  'object-is-record': { source: cell('const p = Object["is"]; return true;', 'boolean'), reason: 'UNSUPPORTED_SYNTAX', at: 'Object["is"]' },
  'object-is-string': { source: str('const p = Object["is"]; return true;', 'boolean'), reason: 'UNSUPPORTED_SYNTAX', at: 'Object["is"]' },
  'object-is-tagged': { source: tagged('const p = Object["is"]; return true;', 'boolean'), reason: 'UNSUPPORTED_SYNTAX', at: 'Object["is"]' },
  'array-length': { source: 'export function f(a: bigint[]): number { a.length++; return 0; }', reason: 'UNSUPPORTED_SYNTAX', at: 'a.length++', arrays: true },
  'equal-array': { source: 'export function f(a: bigint[], b: number[]): boolean { return a === b; }', reason: 'UNSUPPORTED_TYPE', at: 'a === b', arrays: true },
  'not-equal-array': { source: 'export function f(a: bigint[], b: number[]): boolean { return a !== b; }', reason: 'UNSUPPORTED_TYPE', at: 'a !== b', arrays: true },
  'conditional-array': { source: 'export function f(p: boolean, a: bigint[], b: number[]): bigint[] { return p ? a : b; }', reason: 'UNSUPPORTED_TYPE', at: 'p ? a : b', arrays: true },
  'declare-array': { source: 'export function f(a: bigint[]): bigint { const b: number[] = a; return 0n; }', reason: 'UNSUPPORTED_TYPE', at: 'b: number[]', arrays: true },
  'assign-array': { source: 'export function f(a: bigint[]): bigint { let b = a; b = 1n; return 0n; }', reason: 'UNSUPPORTED_TYPE', at: 'b = 1n', arrays: true },
  'read-element': { source: 'export function f(a: bigint[]): bigint { return a[0n]!; }', reason: 'UNSUPPORTED_TYPE', at: 'a[0n]', arrays: true },
  'read-element-boolean': { source: 'export function f(a: boolean[]): boolean { return a[0n]!; }', reason: 'UNSUPPORTED_TYPE', at: 'a[0n]', arrays: true },
  'read-element-number': { source: 'export function f(a: number[]): number { return a[0n]!; }', reason: 'UNSUPPORTED_TYPE', at: 'a[0n]', arrays: true },
  'read-element-string': { source: 'export function f(a: string[]): string { return a[0n]!; }', reason: 'UNSUPPORTED_TYPE', at: 'a[0n]', arrays: true },
  'write-element': { source: 'export function f(a: bigint[]): bigint { a[0n] = 1n; return 0n; }', reason: 'UNSUPPORTED_TYPE', at: 'a[0n]', arrays: true },
  'write-element-boolean': { source: 'export function f(a: boolean[]): bigint { a[0n] = true; return 0n; }', reason: 'UNSUPPORTED_TYPE', at: 'a[0n]', arrays: true },
  'write-element-number': { source: 'export function f(a: number[]): bigint { a[0n] = 1; return 0n; }', reason: 'UNSUPPORTED_TYPE', at: 'a[0n]', arrays: true },
  'write-element-string': { source: 'export function f(a: string[]): bigint { a[0n] = "x"; return 0n; }', reason: 'UNSUPPORTED_TYPE', at: 'a[0n]', arrays: true },
  'allocate-array': { source: 'export function f(): bigint { return [1n][0]!; }', reason: 'UNSUPPORTED_SYNTAX', at: '[1n][0]', arrays: true },
  'initial-element': { source: 'export function f(): bigint { const a: bigint[] = [1n, , 2n]; return 0n; }', reason: 'UNSUPPORTED_SYNTAX', at: '[1n, , 2n]', arrays: true },
  'initial-element-boolean': { source: 'export function f(): bigint { const a: boolean[] = [true, 1n]; return 0n; }', reason: 'UNSUPPORTED_TYPE', at: '[true, 1n]', arrays: true },
  'initial-element-number': { source: 'export function f(): bigint { const a: number[] = [1, 1n]; return 0n; }', reason: 'UNSUPPORTED_TYPE', at: '[1, 1n]', arrays: true },
  'initial-element-string': { source: 'export function f(): bigint { const a: string[] = ["x", 1n]; return 0n; }', reason: 'UNSUPPORTED_TYPE', at: '["x", 1n]', arrays: true },
  'argument-array': { source: 'export function f(): bigint { return g([1n]); }\nfunction g(a: bigint[]): bigint { return 0n; }', reason: 'UNSUPPORTED_SYNTAX', at: '[1n]', arrays: true, problem: 'g is not available' },
};
// A function of two strings, and of two values that can be null.
Object.assign(NEIGHBORS, {
  'literal-string': str('return `a`;'),
  'equal-string': str('return x == y;', 'boolean'),
  'not-equal-string': str('return x != y;', 'boolean'),
  'conditional-string': str('return x ? x : y;'),
  'declare-string': str('let z: string; z = x; return z;'),
  'assign-string': str('let a = x, b = y; a = b = x; return a;'),
  'return-string': str('return;'),
  'call-string': str('return f(x, y);'),
  'argument-string': str('return f(x, ...y);'),
  'read-field-string': texts('return a["s"];'),
  'write-field-string': texts('return a.s ||= "b";'),
  'literal-null': tagged('return x == null;', 'boolean'),
  'literal-undefined': tagged('return void 0;', 'undefined'),
  'equal-tagged': tagged('return x == y;', 'boolean'),
  'not-equal-tagged': tagged('return x != y;', 'boolean'),
  'conditional-tagged': tagged('return x ? x : y;'),
  'declare-tagged': tagged('let z: bigint | null; z = x; return z;'),
  'assign-tagged': tagged('let a = x, b = y; a = b = x; return a;'),
  'return-tagged': tagged('return;', 'bigint | undefined'),
  'call-tagged': tagged('return f(x, y);'),
  'wrap-tagged': tagged('const c: bigint | string | null = 1n; return x;'),
  narrow: tagged('return x!;', 'bigint'),
  'argument-tagged': tagged('return f(x, ...y);'),
  'initial-field-string': texts('const c = { get s() { return "a"; } }; return a.s;'),
  'initial-field-tagged': texts('const c = { get v() { return null; } }; return a.s;'),
  'length-string': str('return x["length"];', 'number'),
  'add-string': str('return x + 1;'),
  'add-assign-string': str('return x += y;'),
  'read-field-tagged': texts('return a["v"] === null ? a.s : b.s;'),
  'write-field-tagged': texts('a.v ??= 1n; return a.s;'),
});

// A function of one number, and one without a written result type.
const math = (body: string, result = 'number') => `export function f(x: number, y: number): ${result} {\n${body}\n}\n`;
const unwritten = (body: string) => `export function f(x: bigint, y: boolean) {\n${body}\n}\n`;

Object.assign(NEIGHBORS, {
  'inferred-result-bigint': unwritten('if (y) return x; return y;'),
  'inferred-result-boolean': unwritten('if (y) return y; return x;'),
  'inferred-result-number': unwritten('if (y) return 1; return x;'),
  'inferred-result-string': unwritten('if (y) return "a"; return null;'),
  'math-abs-number': math('return Math["abs"](x);'),
  'math-sqrt-number': math('return Math.cbrt(x);'),
  'math-floor-number': math('const f = Math.floor; return x;'),
  'math-ceil-number': math('return Math?.ceil(x);'),
  'math-trunc-number': math('const { trunc } = Math; return x;'),
  'math-round-number': math('return Math.fround(x);'),
  'math-sign-number': math('return Math.sign(...[x]);'),
  'math-max-number': math('return Math.max(x, ...[y]);'),
  'math-min-number': math('return Math.hypot(x, y);'),
  'math-constant-number': math('return Math["PI"];'),
});

// A module variable that is no constant with a literal.
const module = (declaration: string, type: string) => `${declaration}\nexport function f(): ${type} { return K; }\n`;

Object.assign(NEIGHBORS, {
  'constant-bigint': module('let K = 1n;', 'bigint'),
  'constant-boolean': module('var K = true;', 'boolean'),
  'constant-number': module('const K = 1 + 1;', 'number'),
  'constant-string': module('const K = `a`;', 'string'),
  'constant-null': module('const [K] = [null];', 'null'),
  'constant-undefined': module('declare const K: undefined;', 'undefined'),
});

const TYPE_NEIGHBORS = ['literal-boolean', 'not', 'and', 'or', 'conditional', 'conditional-boolean', 'literal-bigint', 'less', 'less-equal', 'greater', 'greater-equal',
  'conditional-record', 'initial-field-boolean', 'initial-field-number', 'conditional-number', 'add-number', 'divide-number', 'less-number', 'less-equal-number', 'greater-number', 'greater-equal-number',
  'conditional-string', 'conditional-tagged', 'wrap-tagged', 'add-string',
  'inferred-result-bigint', 'inferred-result-boolean', 'inferred-result-number', 'inferred-result-string'];

for (const [id] of COVERAGE) {
  test(`${id}-neighbor`, LIMIT, async () => {
    assert.ok(NEIGHBORS[id], `no neighbor for ${id}`);
    // A function that calls itself is what stands beside an accepted call.
    if (/^call(-|$)/.test(id)) return void await recursion(NEIGHBORS[id]);
    // An argument that is refused, in a call that has a callee.
    if (/^argument(-|$)/.test(id)) {
      const found = await check(NEIGHBORS[id], undefined, { problem: 'f is on a cycle of calls' });
      assert.match(found.rejections.map((r) => r.message).join('; '), /SpreadElement is not supported|an object literal may only be the whole value of a variable/);
      return;
    }
    await rejected(NEIGHBORS[id], TYPE_NEIGHBORS.includes(id) ? 'UNSUPPORTED_TYPE' : 'UNSUPPORTED_SYNTAX');
  });
}

const TAGGED_ARRAY_RULES = ['tagged-array-domain', 'read-element-tagged', 'write-element-tagged', 'initial-element-tagged'];

const RECORD_ARRAY_RULES = ['record-array-domain', 'read-element-record', 'write-element-record', 'initial-element-record'];

const QUALIFICATION_RULES = [
    'function-value', 'default-import', 'bit-and-number', 'bit-or-number', 'bit-xor-number', 'bit-not-number',
    'shift-left-number', 'shift-right-number', 'shift-right-unsigned-number', 'bit-and-assign-number',
    'bit-or-assign-number', 'bit-xor-assign-number', 'shift-left-assign-number', 'shift-right-assign-number',
    'shift-right-unsigned-assign-number', 'bit-not', 'bit-and-mask', 'shift-left', 'shift-right',
    'bit-and-mask-assign', 'shift-left-assign', 'shift-right-assign', 'remainder-number', 'remainder-assign-number',
    'power', 'power-assign', 'global-nan', 'global-infinity', 'number-is-nan', 'number-is-finite',
    'number-is-integer', 'number-is-safe-integer', 'number-max-safe-integer', 'object-is-bigint',
    'object-is-boolean', 'object-is-number', 'object-is-record', 'object-is-string', 'object-is-tagged',
    'array-length', 'equal-array', 'not-equal-array', 'conditional-array', 'declare-array', 'assign-array',
    'read-element', 'read-element-boolean', 'read-element-number', 'read-element-string', 'write-element',
    'write-element-boolean', 'write-element-number', 'write-element-string', 'allocate-array', 'initial-element',
    'initial-element-boolean', 'initial-element-number', 'initial-element-string', 'argument-array', 'forall', 'exists',
    ...TAGGED_ARRAY_RULES, ...RECORD_ARRAY_RULES,
];

const PROMOTED_CAPABILITY_GROUPS: Partial<Record<CapabilityId, string[]>> = {
  'function.value': ['function-value', 'default-import'],
  'scalar.number-bits': ['bit-and-number', 'bit-or-number', 'bit-xor-number', 'bit-not-number', 'bit-and-assign-number', 'bit-or-assign-number', 'bit-xor-assign-number'],
  'scalar.number-shift': ['shift-left-number', 'shift-right-number', 'shift-right-unsigned-number', 'shift-left-assign-number', 'shift-right-assign-number', 'shift-right-unsigned-assign-number'],
  'scalar.bigint-bits': ['bit-not', 'bit-and-mask', 'shift-left', 'shift-right', 'bit-and-mask-assign', 'shift-left-assign', 'shift-right-assign'],
  'scalar.number-remainder': ['remainder-number', 'remainder-assign-number'],
  'scalar.bigint-power': ['power', 'power-assign'],
  'scalar.builtins': ['global-nan', 'global-infinity', 'number-is-nan', 'number-is-finite', 'number-is-integer', 'number-is-safe-integer', 'number-max-safe-integer', 'object-is-bigint', 'object-is-boolean', 'object-is-number', 'object-is-record', 'object-is-string', 'object-is-tagged'],
  'heap.array': ['array-length', 'equal-array', 'not-equal-array', 'conditional-array', 'declare-array', 'assign-array', 'read-element', 'read-element-boolean', 'read-element-number', 'read-element-string', 'write-element', 'write-element-boolean', 'write-element-number', 'write-element-string', 'allocate-array', 'initial-element', 'initial-element-boolean', 'initial-element-number', 'initial-element-string', 'argument-array'],
  'contract.quantifier': ['forall', 'exists'],
  'heap.array.tagged': TAGGED_ARRAY_RULES,
  'heap.array.record': RECORD_ARRAY_RULES,
};

const PROMOTED_REPRESENTATION_GROUPS: Record<string, string[]> = {
  null: ['function-value', 'default-import', 'global-nan', 'global-infinity', 'number-max-safe-integer', 'forall', 'exists', 'tagged-array-domain', 'record-array-domain'],
  bigint: ['bit-not', 'bit-and-mask', 'shift-left', 'shift-right', 'bit-and-mask-assign', 'shift-left-assign', 'shift-right-assign', 'power', 'power-assign', 'object-is-bigint'],
  number: ['bit-and-number', 'bit-or-number', 'bit-xor-number', 'bit-not-number', 'shift-left-number', 'shift-right-number', 'shift-right-unsigned-number', 'bit-and-assign-number', 'bit-or-assign-number', 'bit-xor-assign-number', 'shift-left-assign-number', 'shift-right-assign-number', 'shift-right-unsigned-assign-number', 'remainder-number', 'remainder-assign-number', 'number-is-nan', 'number-is-finite', 'number-is-integer', 'number-is-safe-integer', 'object-is-number'],
  boolean: ['object-is-boolean'], record: ['object-is-record', ...RECORD_ARRAY_RULES.slice(1)], string: ['object-is-string'], tagged: ['object-is-tagged', ...TAGGED_ARRAY_RULES.slice(1)],
  array: ['array-length', 'equal-array', 'not-equal-array', 'conditional-array', 'declare-array', 'assign-array', 'read-element', 'read-element-boolean', 'read-element-number', 'read-element-string', 'write-element', 'write-element-boolean', 'write-element-number', 'write-element-string', 'allocate-array', 'initial-element', 'initial-element-boolean', 'initial-element-number', 'initial-element-string', 'argument-array'],
};

test('all rule IDs are explicitly covered, with promoted rule representation and capability expectations', () => {
  const rules = rulesFile().rules;
  const ids = rules.map(({ id }) => id);
  const promoted = Object.values(PROMOTED_CAPABILITY_GROUPS).flatMap((group) => group ?? []);
  assert.equal(new Set(promoted).size, promoted.length, 'promoted capability groups repeat a rule');
  assert.deepEqual([...new Set(promoted)].sort(), [...QUALIFICATION_RULES].sort());
  const expected = [...COVERAGE.map(([id]) => id), ...QUALIFICATION_RULES];
  assert.equal(new Set(expected).size, expected.length, 'coverage groups repeat a rule');
  assert.deepEqual([...expected].sort(), [...ids].sort());

  const representationEntries = Object.entries(PROMOTED_REPRESENTATION_GROUPS).flatMap(([representation, group]) =>
    group.map((id) => [id, representation] as const));
  assert.equal(new Set(representationEntries.map(([id]) => id)).size, representationEntries.length,
    'promoted representation groups repeat a rule');
  assert.deepEqual(representationEntries.map(([id]) => id).sort(), [...QUALIFICATION_RULES].sort());
  for (const [id, representation] of representationEntries) {
    assert.equal(rules.find((rule) => rule.id === id)?.representation, representation === 'null' ? null : representation, id);
  }
  for (const [capability, group] of Object.entries(PROMOTED_CAPABILITY_GROUPS) as [CapabilityId, string[]][]) {
    for (const id of group) {
      const expectedCapabilities = capability === 'heap.array' ? ['heap.array', 'scalar.number']
        : capability === 'heap.array.tagged' ? ['heap.array', 'heap.array.tagged', 'scalar.number', 'scalar.tagged']
        : capability === 'heap.array.record' ? ['heap.array', 'heap.array.record', 'heap.record', 'scalar.number'] : [capability];
      assert.deepEqual(capabilitiesOf([id], []).capabilities, expectedCapabilities.sort(), id);
    }
  }

  for (const id of ['number-is-nan', 'number-is-finite', 'number-is-integer', 'number-is-safe-integer']) {
    assert.deepEqual(rules.find((rule) => rule.id === id)?.signatures, [
      { operands: ['number'], result: 'boolean' }, { operands: ['number?'], result: 'boolean' },
    ], id);
  }
  for (const id of ['forall', 'exists']) {
    assert.deepEqual(rules.find((rule) => rule.id === id)?.signatures, [
      { operands: ['number', 'number', 'boolean'], result: 'boolean' },
    ], id);
  }
});

test('staged rules have one explicit refused neighbor each', () => {
  const staged = JSON.parse(readFileSync(new URL('../../semantics/rules-closed.json', import.meta.url), 'utf8')) as { rules: Rule[] };
  const all = [...rulesFile().rules, ...staged.rules];
  assert.deepEqual(all.map(({ id }) => id).filter((id) => QUALIFICATION_RULES.includes(id)), QUALIFICATION_RULES);
  assert.deepEqual(Object.keys(QUALIFICATION_NEIGHBORS), QUALIFICATION_RULES.filter((id) => id !== 'forall' && id !== 'exists' && !TAGGED_ARRAY_RULES.includes(id) && !RECORD_ARRAY_RULES.includes(id)));
});

for (const [id, neighbor] of Object.entries(QUALIFICATION_NEIGHBORS)) {
  test(`${id}-neighbor`, LIMIT, async () => {
    const found = await check(neighbor.source, undefined, neighbor);
    assert.ok(neighbor.source.includes(neighbor.at), `${id}: the refused source lost ${neighbor.at}`);
    assert.equal(found.reasonCode, neighbor.reason, JSON.stringify(found.rejections));
    assert.ok(found.rejections.some(({ range }) => range !== null),
      `${id}: refusal does not cover ${neighbor.at}: ${JSON.stringify(found.rejections)}`);
  });
}

test('returns every rejected location, with its range', LIMIT, async () => {
  const source = fn('var a = 1n; do {} while (true); return +x + 1;');
  const found = await rejected(source, 'UNSUPPORTED_SYNTAX');
  assert.deepEqual(found.rejections.map((r) => source.slice(r.range!.start, r.range!.end)),
    ['var a = 1n;', 'do {} while (true);', '+x']);
});

// Names must be local, declared before use, and a const is not assigned. All are UNSUPPORTED_SYNTAX.
const NAMES: Record<string, string> = {
  global: fn('return undefined;'),
  'global NaN': fn('return NaN;'),
  'module constant': `const k = 1n;\n${fn('return k;')}`,
  'own name': fn('return f;'),
  arguments: fn('return arguments;'),
  'out of its block': fn('{ const a = x; } return a;'),
  'out of its branch': fn('if (true) { const a = x; } return a;'),
  'used before the declaration': fn('const a = b; const b = x; return a;'),
  'assigned before the declaration': fn('a = y; let a = x; return a;'),
  'in its own value': fn('const x1 = x1; return x;'),
  'x = x in an inner block': fn('{ const x = x; return x; }'),
  'the inner name hides the outer one from the start of its block': fn('const a = x; { const b = a; const a = y; return b; }'),
  'hidden parameter before its declaration': fn('{ const b = x; let x = y; return b; }'),
  'const assigned': fn('const a = x; a = y; return a;'),
  'assignment to a global': fn('z = x; return x;'),
  'assignment to the function': fn('f = x; return x;'),
};

for (const [name, source] of Object.entries(NAMES)) {
  test(`rejected name: ${name}`, LIMIT, async () => {
    // The global `undefined` is an expression, so what refuses it is its type.
    assert.equal((await rejected(source, name === 'global' ? 'UNSUPPORTED_TYPE' : 'UNSUPPORTED_SYNTAX')).rejections.length, 1);
  });
}

// All UNSUPPORTED_TYPE.
const TYPES: Record<string, string> = {
  'number literal as bigint': fn('return 1;'),
  'number result': 'function f(x: bigint): number { return x; }',
  'literal parameter': 'function f(x: 0n): bigint { return x; }',
  'literal result': 'function f(x: bigint): 0n { return 0n; }',
  'union parameter': 'function f(x: 1n | 2n): bigint { return x; }',
  'alias of a union': 'type T = bigint | boolean;\nfunction f(x: T): bigint { return 0n; }',
  'optional parameter': 'function f(x?: bigint): bigint { return 0n; }',
  'optional parameter of an allowed type': 'function f(x?: boolean): boolean { return true; }',
  'no parameter type': 'function f(x): bigint { return 0n; }',
  'no result type': 'function f(x: bigint) { return x; }',
  'type predicate': 'function f(x: bigint): x is bigint { return true; }',
  'branded type': 'function f(x: bigint & { b: true }): bigint { return x; }',
  'any': 'function f(x: any): bigint { return x; }',
  'variable type': fn('const a: 0n = 0n; return a;'),
  'variable of another type than its value': fn('const a: boolean = x; return x;'),
  'assignment of another type': fn('let a = x; a = true; return a;'),
  'return of another type': fn('return true;'),
  'a string as a bigint': fn('return "a";'),
  'an incremented string': fn('let a = "a"; a++; return x;'),
  'bigint condition': fn('if (x) { return x; } return y;'),
  'mixed equality': fn('return x === true;', 'boolean'),
  'ordered booleans': fn('return true < false;', 'boolean'),
  'added booleans': fn('return true + false;'),
  'mixed branches': fn('return true ? x : false;'),
  'negated boolean': fn('return -true;'),
  'a narrowed variable keeps its declared type': 'function f(x: bigint | boolean): bigint { x = 1n; return x; }',
};

for (const [name, source] of Object.entries(TYPES)) {
  test(`rejected type: ${name}`, LIMIT, async () => { await rejected(source, 'UNSUPPORTED_TYPE'); });
}

test('one rejected value gives one rejection, not one for every use', LIMIT, async () => {
  const found = await rejected(fn('const a = x + true; const b = a + 1n; if (b > 0n) { return a; } return b;'), 'UNSUPPORTED_TYPE');
  assert.equal(found.rejections.length, 1);
});

test('the first check in the order gives the reason, and every location is returned', LIMIT, async () => {
  const source = 'function f(x: symbol): bigint { return z + +1n; }';
  const found = await rejected(source, 'UNSUPPORTED_SYNTAX');
  assert.deepEqual(found.rejections.map((r) => r.reasonCode), ['UNSUPPORTED_SYNTAX', 'UNSUPPORTED_SYNTAX', 'UNSUPPORTED_TYPE']);
});

const NO_RETURN: Record<string, string> = {
  'empty body': fn(''),
  'no return': fn('const a = x;'),
  'if without else': fn('if (x > y) { return x; }'),
  'a constant condition': fn('if (true) { return x; }'),
  'one branch': fn('if (x > y) { return x; } else { x = y; }'),
  'else if without else': fn('if (x > y) return x; else if (x < y) return y;'),
  'empty block': fn('{ }'),
  'only the else branch returns': fn('if (x > y) { x = y; } else { return x; }'),
};

for (const [name, source] of Object.entries(NO_RETURN)) {
  test(`missing return: ${name}`, LIMIT, async () => { await rejected(source, 'MISSING_RETURN'); });
}

// A branch and its braces are one level, so every one of these is within the limit.
test('the return check reads all the nesting that the limit allows', LIMIT, async () => {
  const around = (levels: number, open: string, inner: string, close: string) =>
    fn(`${open.repeat(levels)} ${inner} ${close.repeat(levels)}`);
  // [name, source for a number of outer levels]; `inner` is one more level.
  const returning: [string, (levels: number) => string][] = [
    ['then branches', (n) => around(n, 'if (true) {', 'if (true) { return x; } else { return y; }', '} else { return y; }')],
    ['else branches', (n) => around(n, 'if (x > y) { return x; } else {', 'if (true) return x; else return y;', '}')],
    ['without braces', (n) => around(n, 'if (true) ', 'if (true) return x; else return y;', ' else return y;')],
    ['else-if chain', (n) => around(n, 'if (x > y) return x; else ', 'if (true) return x; else return y;', '')],
    ['blocks', (n) => around(n, '{', '{ return x; }', '}')],
  ];
  const ending: [string, (levels: number) => string][] = [
    ['then branches', (n) => around(n, 'if (x > y) {', 'if (true) { x = y; } else { x = y; }', '} else { return x; }')],
    ['else branches', (n) => around(n, 'if (x > y) { return x; } else {', 'if (true) { return x; }', '}')],
    ['without braces', (n) => around(n, 'if (true) ', 'if (true) x = y; else return x;', ' else return y;')],
    ['else-if chain', (n) => around(n, 'if (x > y) return x; else ', 'if (true) return x;', '')],
    ['blocks', (n) => around(n, '{', '{ x = y; }', '}')],
  ];
  for (const levels of [99, 100, 101, 150, 199]) {
    for (const [name, source] of returning) assert.deepEqual((await check(source(levels))).rejections, [], `${name} ${levels}`);
    for (const [name, source] of ending) assert.equal((await check(source(levels))).reasonCode, 'MISSING_RETURN', `${name} ${levels}`);
  }
});

// Catches a stack overflow, from a list passed as arguments. A lookup that grows with the list only
// makes the test slower, so it goes unnoticed here. The lists are about as long as the limit on a
// function's length allows.
test('long lists of statements, declarators and parameters are no problem', LIMIT, async () => {
  const many = (count: number, item: (i: number) => string, join = '') => Array.from({ length: count }, (_, i) => item(i)).join(join);
  await accepted(fn(`${many(131_000, () => '{}')} return x;`));
  await accepted(fn(`${many(65_000, () => 'x=y;')} return x;`));
  await accepted(fn(`let ${many(25_000, (i) => `a${i}=x`, ',')}; return x;`));
  const parameters = (count: number) => `function f(${many(count, (i) => `p${i}:bigint`, ',')}): bigint { return p0; }`;
  assert.equal((await accepted(parameters(18_000))).parameters.length, 18_000);
  // Over the limit the answer is just as orderly.
  await rejected(fn(`${many(200_000, () => '{}')} return x;`), 'UNSUPPORTED_SYNTAX');
  await rejected(parameters(100_000), 'UNSUPPORTED_SYNTAX');
});

test('a condition is one level inside its if', LIMIT, async () => {
  const condition = (negations: number) => fn(`if (${'!'.repeat(negations)}true) { return x; } return y;`);
  await accepted(condition(199));
  await rejected(condition(200), 'UNSUPPORTED_SYNTAX');
});

test('booleans in both branches of a conditional', LIMIT, async () => {
  await accepted(fn('return x > y ? true : false;', 'boolean'));
});

test('a bigint literal has at most 10,000 UTF-16 units of source text', LIMIT, async () => {
  const literal = (text: string) => fn(`return /* ${'c'.repeat(10_000)} */ ${text};`);
  for (const [prefix, digits] of [['', '1'], ['0x', 'F'], ['0b', '1'], ['', '1_1']]) {
    const sized = (length: number) => `${prefix}${digits!.repeat(length).slice(0, length - prefix!.length - 1)}n`
      .replace(/_n$/, '1n');
    await accepted(literal(sized(10_000)));
    const found = await rejected(literal(sized(10_001)), 'UNSUPPORTED_SYNTAX');
    assert.equal(found.rejections.length, 1);
  }
});

const LONG = `0x${'F'.repeat(10_000)}n`;
const uses = (type: string) => `export function f(x: ${type}): ${type} { const y: ${type} = x; return y; }\n`;
// `count` aliases, each naming the next; the last one names the keyword.
const chain = (count: number) =>
  `${Array.from({ length: count }, (_, i) => `type A${i} = ${i + 1 < count ? `A${i + 1}` : 'bigint'};`).join('\n')}\n${uses('A0')}`;

const WRITTEN: Record<string, [string, Record<string, string>?]> = {
  keyword: [uses('bigint')],
  parentheses: [uses('((boolean))')],
  alias: [`type T = bigint;\n${uses('T')}`],
  'alias in parentheses': [`type T = (boolean);\n${uses('(T)')}`],
  'alias of an alias': [`type T = U; type U = bigint;\n${uses('T')}`],
  '100 aliases in a row': [chain(100)],
  imported: [`import { T } from './b';\n${uses('T')}`, { 'b.ts': 'export type T = bigint;' }],
  'import type': [`import type { T } from './b';\n${uses('T')}`, { 'b.ts': 'export type T = boolean;' }],
  'another name': [`import { T as U } from './b';\n${uses('U')}`, { 'b.ts': 'export type T = bigint;' }],
  're-exported': [`import { V } from './b';\n${uses('V')}`,
    { 'b.ts': "export type { U as V } from './c';", 'c.ts': 'type T = bigint; export { T as U };' }],
  'through export *': [`import { T } from './b';\n${uses('T')}`,
    { 'b.ts': "export * from './c';", 'c.ts': 'export type T = bigint;' }],
};

for (const [name, [source, files]] of Object.entries(WRITTEN)) {
  test(`written type: ${name}`, LIMIT, async () => {
    const found = await check(source, undefined, { files: files ?? {} });
    assert.deepEqual(found.rejections, [], source.slice(0, 200));
  });
}

const NOT_WRITTEN: Record<string, [string, Record<string, string>?]> = {
  'a long literal': [uses(LONG)],
  'alias of a long literal': [`type T = ${LONG};\n${uses('T')}`],
  'imported alias of a long literal': [`import { T } from './b';\n${uses('T')}`, { 'b.ts': `export type T = ${LONG};` }],
  typeof: [`const k: bigint = 1n;\n${uses('typeof k')}`],
  union: [uses('true | false')],
  'alias of a union': [`type T = true | false;\n${uses('T')}`],
  'computed type': [uses('NonNullable<bigint>')],
  'alias with type parameters': [`type T<U = bigint> = bigint;\n${uses('T')}`],
  'alias with a type argument': [`type T<U> = U;\n${uses('T<bigint>')}`],
  'alias of itself': [`type T = T;\n${uses('T')}`],
  'aliases of each other': [`type T = U; type U = T;\n${uses('T')}`],
  '101 aliases in a row': [chain(101)],
  'interface and class that merge': [`interface T {} class T {}\n${uses('T')}`],
  'interfaces that merge': [`interface T {} interface T {}\n${uses('T')}`],
  'namespace of the same name': [`type T = bigint; namespace T {}\n${uses('T')}`],
  'interface before the alias': [`interface T {} type T = bigint;\n${uses('T')}`],
  'value of the same name': [`type T = bigint; const T = 1n;\n${uses('T')}`],
  interface: [`interface T {}\n${uses('T')}`],
  'qualified name': [`import * as b from './b';\n${uses('b.T')}`, { 'b.ts': 'export type T = bigint;' }],
  'missing import': [`import { T } from './b';\n${uses('T')}`, { 'b.ts': 'export {};' }],
  'unknown name': [uses('Missing')],
  'a type parameter of the same name': [`type T = bigint;\nexport function f<T>(x: T): bigint { return 0n; }`],
  'a local type of the same name': [`type T = bigint;\nexport function f(x: bigint): bigint { type T = string; const a: T = x; return x; }`],
};

for (const [name, [source, files]] of Object.entries(NOT_WRITTEN)) {
  test(`written type refused: ${name}`, LIMIT, async () => {
    const found = await check(source, undefined, { files: files ?? {} });
    assert.ok(found.rejections.some((r) => r.reasonCode === 'UNSUPPORTED_TYPE'), JSON.stringify(found.rejections).slice(0, 300));
  });
}

// `uses` parameters of type T, where T is imported and reaches the keyword through `chain` aliases.
const manyUses = (uses: number, last = 'bigint', chain = 50) => ({
  source: `import { T } from './b';\nexport function f(${Array.from({ length: uses }, (_, i) => `p${i}: T`).join(', ')}): T { return p0; }`,
  files: { 'b.ts': `export ${Array.from({ length: chain }, (_, i) => `type ${i ? `A${i}` : 'T'} = ${i + 1 < chain ? `A${i + 1}` : last};`).join('\n')}` },
});

test('an alias is followed once, however often it is used', LIMIT, async () => {
  // One question for each use, one for each further alias of the chain, and one for the import.
  for (const [last, reasonCode] of [['bigint', null], ['symbol', 'UNSUPPORTED_TYPE']] as const) {
    const { source, files } = manyUses(200, last);
    const asked: string[] = [];
    const found = await check(source, undefined, { files, asked });
    assert.equal(found.reasonCode, reasonCode);
    assert.deepEqual([asked.filter((name) => name === 'getSymbolAtLocation').length,
      asked.filter((name) => name === 'getAliasedSymbol').length], [201 + 49, 1]);
  }
});

test('a kept answer still counts the aliases before it', LIMIT, async () => {
  const chained = (count: number) => Array.from({ length: count }, (_, i) => `type A${i} = ${i + 1 < count ? `A${i + 1}` : 'bigint'};`).join('\n');
  // A1 is read first, with 100 aliases, and then A0, with 101.
  const source = `${chained(101)}\nexport function f(x: A1, y: A0, z: A1): bigint { return x; }`;
  const found = await rejected(source, 'UNSUPPORTED_TYPE');
  assert.deepEqual(found.rejections.map((r) => source.slice(r.range!.start, r.range!.end)), ['A0']);
  // The other order: the failure of A0 says nothing about the aliases behind it.
  const reversed = `${chained(101)}\nexport function f(y: A0, x: A1): bigint { return x; }`;
  assert.equal((await rejected(reversed, 'UNSUPPORTED_TYPE')).rejections.length, 1);
});

// The count kept for a name inside a chain decides whether a later chain that joins it is too long.
test('a chain that joins an earlier one in the middle counts the aliases from there on', LIMIT, async () => {
  const chain = (prefix: string, count: number, last: string) =>
    Array.from({ length: count }, (_, i) => `type ${prefix}${i} = ${i + 1 < count ? `${prefix}${i + 1}` : last};`).join('\n');
  // A0 is 100 aliases long, so A50 is 50. B0 adds 50 to them and C0 adds 51.
  const types = `${chain('A', 100, 'bigint')}\n${chain('B', 50, 'A50')}\n${chain('C', 51, 'A50')}`;
  // The kept count of A50 comes from the walk that started at A0, or from one that started at A50.
  for (const first of ['A0', 'A50']) {
    const source = `${types}\nexport function f(x: ${first}, y: B0, z: C0): bigint { return x; }`;
    const found = await rejected(source, 'UNSUPPORTED_TYPE');
    assert.deepEqual(found.rejections.map((r) => source.slice(r.range!.start, r.range!.end)), ['C0'], first);
  }
});

test('at most 100 rejections are listed, and a last one counts the others', LIMIT, async () => {
  // Each unary plus is one rejection of the syntax check.
  const source = (count: number) => fn(`${'x = +x; '.repeat(count)}return x;`);
  assert.equal((await rejected(source(100), 'UNSUPPORTED_SYNTAX')).rejections.length, 100);
  for (const count of [101, 20_000]) {
    const text = source(count);
    const { rejections } = await rejected(text, 'UNSUPPORTED_SYNTAX');
    assert.equal(rejections.length, 101);
    assert.match(rejections[100]!.message, new RegExp(`${count - 100} more`));
    assert.deepEqual(rejections[100]!.range, { start: text.indexOf('export'), end: text.lastIndexOf('}') + 1 });
    assert.equal(rejections[99]!.range!.start, text.indexOf('+x') + 99 * 'x = +x; '.length);
  }
});

test('the first check still gives the reason when its rejection comes late in the source', LIMIT, async () => {
  const found = await rejected(fn(`${'x = true; '.repeat(300)}return +x;`), 'UNSUPPORTED_SYNTAX');
  assert.equal(found.rejections.length, 101);
  assert.equal(found.rejections[0]!.reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.equal(found.rejections[100]!.reasonCode, 'UNSUPPORTED_SYNTAX');
});

const MAX_FUNCTION = 262_144;
// A function of exactly this many UTF-16 units from `export` to the closing brace.
function sized(units: number): string {
  const [head, tail] = ['export function f(x: bigint): bigint { /*', '*/ return x; }'];
  return `// before\n${head}${'c'.repeat(units - head.length - tail.length)}${tail}\n// after\n`;
}

test('a function has at most 262,144 UTF-16 units, and a longer one is not read', LIMIT, async () => {
  await accepted(sized(MAX_FUNCTION));
  let reads = 0;
  const wrap = (fn: FunctionDeclaration) => new Proxy(fn, {
    get(target, property) {
      if (property === 'end') return target.end;
      if (property === 'getStart') return target.getStart.bind(target);
      reads++;
      return Reflect.get(target, property, target);
    },
  });
  const source = sized(MAX_FUNCTION + 1);
  const found = await check(source, { effects: [], invariants: [{ loop: { startByte: 0, endByte: 1 }, clauses: [] }] }, { wrap });
  assert.equal(found.reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.equal(found.rejections.length, 1);
  assert.deepEqual(found.rejections[0]!.range, { start: source.indexOf('export'), end: source.lastIndexOf('}') + 1 });
  assert.equal(reads, 0);
});

test('a block, or an if with two returning branches, returns', LIMIT, async () => {
  await accepted(fn('{ { return x; } }'));
  await accepted(fn('if (x > y) { { return x; } } else if (x < y) { return y; } else return x; x = y;'));
});

test('type errors that the file hides', LIMIT, async () => {
  for (const comment of ['// @ts-ignore', '/* @ts-expect-error */', '// @ts-nocheck', '// @TS-NOCHECK']) {
    // The directive check comes before the syntax check.
    const found = await rejected(`${comment}\n${fn('var a = x; return a;')}`, 'UNSUPPORTED_SYNTAX');
    assert.match(found.rejections[0]!.message, /@ts-/i, comment);
  }
});

test('an invariant for a function without a loop is refused', LIMIT, async () => {
  const invariants = [{ loop: { startByte: 0, endByte: 1 }, clauses: [] }];
  const found = await check(fn('return x;'), { effects: [], invariants });
  assert.equal(found.reasonCode, 'INVALID_CONTRACT');
  assert.deepEqual(found.rejections.map((r) => r.range), [null]);
  assert.match(found.rejections[0]!.message, /invariants\[0\]: no loop/);
});

const RECORD_FORMS: Record<string, [body: string, rules: string[], result?: string]> = {
  'a read': ['return a.value;', ['read-field', 'return']],
  'an escaped name of a field': ['return a.v\\u0061lue;', ['read-field', 'return']],
  'a read behind parentheses': ['return ((a)).value;', ['read-field', 'return']],
  'a write': ['a.value = 1n; return 0n;', ['literal-bigint', 'return', 'write-field']],
  identity: ['return a === b && a !== b;', ['and', 'equal-record', 'not-equal-record', 'return-boolean'], 'boolean'],
  'a second name': ['const c = a; let d = c; d = b; d.open = true; return c.value;',
    ['assign-record', 'declare-record', 'literal-boolean', 'read-field', 'return', 'write-field-boolean']],
  'a choice of records': ['const c = a.open ? a : b; return c.value;', ['conditional-record', 'declare-record', 'read-field', 'read-field-boolean', 'return']],
  'a literal': ['const c = { value: a.value, open: true }; return c.value;', ['allocate-record', 'declare-record', 'initial-field', 'initial-field-boolean', 'literal-boolean', 'read-field', 'return']],
  'a literal in parentheses': ['const c: Cell = ({ value: 1n, open: false }); return c.value;', ['allocate-record', 'declare-record', 'initial-field', 'initial-field-boolean', 'literal-bigint', 'literal-boolean', 'read-field', 'return']],
  'an assigned literal': ['let c = a; c = { value: 1n, open: true }; return c.value;', ['allocate-record', 'assign-record', 'declare-record', 'initial-field', 'initial-field-boolean', 'literal-bigint', 'literal-boolean', 'read-field', 'return']],
  'a shorthand': ['const value = 1n; const c = { value }; return c.value;', ['allocate-record', 'declare', 'declare-record', 'initial-field', 'literal-bigint', 'read-field', 'return']],
};
for (const [name, [body, rules, result]] of Object.entries(RECORD_FORMS)) {
  test(`accepted record form: ${name}`, LIMIT, async () => {
    const found = await accepted(cell(body, result));
    assert.deepEqual(found.rules, rules);
  });
}

// The expected text is that of the span.
const RECORD_REFUSALS: Record<string, [body: string, reasonCode: string, span: string, result?: string]> = {
  'element access': ['return a["value"];', 'UNSUPPORTED_SYNTAX', 'a["value"]'],
  'optional chain': ['return a?.value;', 'UNSUPPORTED_SYNTAX', '?.'],
  'non-null assertion': ['return a!.value;', 'UNSUPPORTED_SYNTAX', 'a!.value'],
  as: ['return (a as Cell).value;', 'UNSUPPORTED_SYNTAX', '(a as Cell).value'],
  satisfies: ['const c = a satisfies Cell; return 0n;', 'UNSUPPORTED_SYNTAX', 'a satisfies Cell'],
  'type assertion': ['const c = <Cell>a; return 0n;', 'UNSUPPORTED_SYNTAX', '<Cell>a'],
  destructuring: ['const { value } = a; return value;', 'UNSUPPORTED_SYNTAX', '{ value }'],
  delete: ['return delete a.value;', 'UNSUPPORTED_SYNTAX', 'delete a.value', 'boolean'],
  in: ["return 'value' in a;", 'UNSUPPORTED_SYNTAX', "'value' in a", 'boolean'],
  new: ['const c = new Cell(); return 0n;', 'UNSUPPORTED_SYNTAX', 'new Cell()'],
  compound: ['return a.value += 1n;', 'UNSUPPORTED_SYNTAX', 'a.value += 1n'],
  increment: ['return a.value++;', 'UNSUPPORTED_SYNTAX', 'a.value++'],
  'chained write': ['a.value = b.value = 1n; return 0n;', 'UNSUPPORTED_SYNTAX', 'b.value = 1n'],
  'optional write': ['a?.value = 1n; return 0n;', 'UNSUPPORTED_SYNTAX', '?.'],
  'field of a choice': ['return (a.open ? a : b).value;', 'UNSUPPORTED_SYNTAX', '(a.open ? a : b).value'],
  'field of a literal': ['return { value: 1n }.value;', 'UNSUPPORTED_SYNTAX', '{ value: 1n }.value'],
  'field of a field': ['return a.value.value;', 'UNSUPPORTED_SYNTAX', 'a.value.value'],
  spread: ['const c = { ...a }; return 0n;', 'UNSUPPORTED_SYNTAX', '...a'],
  method: ['const c = { value() { return 1n; } }; return 0n;', 'UNSUPPORTED_SYNTAX', 'value() { return 1n; }'],
  getter: ['const c = { get value() { return 1n; } }; return 0n;', 'UNSUPPORTED_SYNTAX', 'get value() { return 1n; }'],
  setter: ['const c = { set value(v: bigint) {} }; return 0n;', 'UNSUPPORTED_SYNTAX', 'set value(v: bigint) {}'],
  'computed name': ['const c = { ["value"]: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '["value"]: 1n'],
  'quoted name': ['const c = { "value": 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '"value": 1n'],
  'numeric name': ['const c = { 1: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '1: 1n'],
  'the same name twice': ['const c = { value: 1n, value: 2n }; return 0n;', 'UNSUPPORTED_SYNTAX', 'value: 2n'],
  'the same name twice, one escaped': ['const c = { value: 1n, v\\u0061lue: 2n }; return 0n;', 'UNSUPPORTED_SYNTAX', 'v\\u0061lue: 2n'],
  'a literal field __proto__': ['const c = { __proto__: a, value: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '__proto__: a'],
  'quoted __proto__': ['const c = { "__proto__": a, value: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '"__proto__": a'],
  'shorthand __proto__': ['const __proto__ = 1n; const c = { __proto__ }; return 0n;', 'UNSUPPORTED_SYNTAX', '__proto__'],
  'computed __proto__': ['const c = { ["__proto__"]: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '["__proto__"]: 1n'],
  'literal in a comparison': ['return a === { value: 1n, open: true };', 'UNSUPPORTED_SYNTAX', '{ value: 1n, open: true }', 'boolean'],
  'literal in a choice': ['const c = a.open ? { value: 1n } : b; return 0n;', 'UNSUPPORTED_SYNTAX', '{ value: 1n }'],
  'literal in a write': ['a.value = { value: 1n }; return 0n;', 'UNSUPPORTED_SYNTAX', '{ value: 1n }'],
  'literal in a literal': ['const c = { value: { value: 1n } }; return 0n;', 'UNSUPPORTED_SYNTAX', '{ value: 1n }'],
  'empty literal': ['const c = {}; return 0n;', 'UNSUPPORTED_TYPE', '{}'],
  'a record in a literal': ['const c = { value: a }; return 0n;', 'UNSUPPORTED_TYPE', 'a'],
  'a record as a condition': ['if (a) {} return 0n;', 'UNSUPPORTED_TYPE', 'a'],
  'a record as an operand': ['return a.value + b;', 'UNSUPPORTED_TYPE', 'a.value + b'],
  'a record under not': ['return !a;', 'UNSUPPORTED_TYPE', '!a', 'boolean'],
  'a record compared with a value': ['return a === 1n;', 'UNSUPPORTED_TYPE', 'a === 1n', 'boolean'],
  'a returned record': ['return a;', 'UNSUPPORTED_TYPE', 'a'],
  'a written value of another type': ['a.value = true; return 0n;', 'UNSUPPORTED_TYPE', 'true'],
  'a literal value of another type': ['const c: Cell = { value: true, open: true }; return 0n;', 'UNSUPPORTED_TYPE', 'true'],
  'a literal field that the type lacks': ['let c = a; c = { value: 1n, open: true, more: 2n }; return 0n;', 'UNSUPPORTED_TYPE', '2n'],
  'a record for a value': ['let n = 1n; n = a; return n;', 'UNSUPPORTED_TYPE', 'a'],
  'a value for a record': ['let c = a; c = 1n; return 0n;', 'UNSUPPORTED_TYPE', '1n'],
  'a field of a value': ['const n = 1n; return n.value;', 'UNSUPPORTED_TYPE', 'value'],
  'a.constructor': ['const c = a.constructor; return 0n;', 'UNSUPPORTED_TYPE', 'constructor'],
};
for (const [name, [body, reasonCode, span, result]] of Object.entries(RECORD_REFUSALS)) {
  test(`refused record form: ${name}`, LIMIT, async () => {
    const source = cell(body, result);
    const found = await rejected(source, reasonCode);
    const { start, end } = found.rejections[0]!.range!;
    assert.equal(source.slice(start, end), span);
  });
}

// What the user has to write instead is in the message.
test('a refused statement or a misplaced literal says what is supported', LIMIT, async () => {
  const statement = 'the only supported expression statements are calls, assignments with = to a variable or a field, ' +
    'and ++, --, +=, -=, *=, /=, %=, &&=, ||=, &=, |=, ^=, <<=, >>= and >>>= on them';
  const literal = 'an object literal may only be the whole value of a variable or of an assignment to a variable';
  for (const [body, message] of [
    ['a.value ??= 2n; return 0n;', 'the operator ??= is not supported'], ['(a.value++); return 0n;', statement],
    ['return { value: 1n };', literal], ['a.value = { value: 1n }; return 0n;', literal],
  ] as const) {
    const found = await rejected(cell(body), 'UNSUPPORTED_SYNTAX');
    assert.equal(found.rejections[0]!.message, message, body);
  }
});

// `++`, `--` and compound assignments on a type that their operator does not take, and on a const. TypeScript
// reports most of these too: this check keeps its own refusal (doc/viper-ts-updates-design.md).
const UPDATE_REFUSALS: [body: string, reasonCode: string, span: string, message: string][] = [
  ['let q = a.open; q++; return 0n;', 'UNSUPPORTED_TYPE', 'q++', '++ needs a bigint or a number, not a boolean'],
  ['a.open--; return 0n;', 'UNSUPPORTED_TYPE', 'a.open--', '-- needs a bigint or a number, not a boolean'],
  ['let c = a; c++; return 0n;', 'UNSUPPORTED_TYPE', 'c++', '++ needs a bigint or a number, not a record'],
  ['let x = 1n; x &&= a.open; return x;', 'UNSUPPORTED_TYPE', 'x &&= a.open', 'and does not accept bigint and boolean'],
  ['let q = a.open; q += q; return 0n;', 'UNSUPPORTED_TYPE', 'q += q', 'add does not accept boolean and boolean'],
  ['a.value += 1; return 0n;', 'UNSUPPORTED_TYPE', 'a.value += 1', 'add does not accept bigint and number'],
  ['const c = 1n; c++; return c;', 'UNSUPPORTED_SYNTAX', 'c', 'a const cannot be assigned'],
  ['const c = 1n; c += 1n; return c;', 'UNSUPPORTED_SYNTAX', 'c', 'a const cannot be assigned'],
];
for (const [body, reasonCode, span, message] of UPDATE_REFUSALS) {
  test(`refused update: ${body}`, LIMIT, async () => {
    const source = cell(body);
    const [first, ...more] = (await rejected(source, reasonCode)).rejections;
    assert.deepEqual([first!.message, source.slice(first!.range!.start, first!.range!.end), more.length], [message, span, 0]);
  });
}

test('a write to a const record is a write, not an assignment of the const', LIMIT, async () => {
  await accepted(cell('const c = a; c.value = 1n; return 0n;'));
});

test('a shorthand reads the variable where a variable and a field have one name', LIMIT, async () => {
  const found = await accepted(cell('const value = true; if (value) { const value = a.value; const c = { value }; return c.value; } return 0n;'));
  assert.deepEqual(found.fields, [{ name: 'value', type: 'bigint' }]);
});

test('two record types of a target that disagree about a modeled field are refused at the second', LIMIT, async () => {
  for (const [second, body] of [
    ['{ value: number }', 'return a.value;'], ['{ value?: bigint }', 'return a.value;'], ['{ value: string }', 'return a.value;'],
    ['{ x: bigint; value(): bigint }', 'return a.value;'],
  ] as const) {
    const source = `export function f(a: { value: bigint }, b: ${second}): bigint { ${body} }`;
    const found = await rejected(source, 'UNSUPPORTED_TYPE');
    assert.equal(found.rejections.length, 1, second);
    const { start, end } = found.rejections[0]!.range!;
    assert.equal(source.slice(start, end), second);
  }
  // The field is not used, so the types may differ.
  await accepted('export function f(a: { value: bigint; x: bigint }, b: { value: number; x: bigint }): bigint { return a.x + b.x; }');
  // A literal without a written type, at its value.
  const source = cell('const c = { value: true }; return a.value;');
  const found = await rejected(source, 'UNSUPPORTED_TYPE');
  assert.equal(source.slice(found.rejections[0]!.range!.start, found.rejections[0]!.range!.end), '{ value: true }');
});

test('a literal field that its written type does not declare as a plain value is refused once', LIMIT, async () => {
  const local = (type: string, literal: string, result = 'return c.w;') =>
    `export function f(): bigint { const c: ${type} = ${literal}; ${result} }`;
  for (const source of [
    local('{ v: 1n }', '{ v: 1n }', 'return 2n;'),
    local('{ v?: bigint; w: bigint }', '{ v: 1n, w: 2n }'),
    local('{ v: bigint | boolean; w: bigint }', '{ v: 1n, w: 2n }'),
    'export function f(a: { v: true; w: bigint }): bigint { a = { v: true, w: 2n }; return a.w; }',
    // Another record type has the field as a value: still one rejection.
    'export function f(b: { v: bigint }): bigint { const c: { v: 1n } = { v: 1n }; return b.v; }',
  ]) {
    const found = await rejected(source, 'UNSUPPORTED_TYPE');
    assert.equal(found.rejections.length, 1, source);
    const { start, end } = found.rejections[0]!.range!;
    assert.equal(source.slice(start, end), /v: (1n|true)(?=,| \};)/.exec(source.slice(source.indexOf('= {')))![1], source);
  }
});

test('the two sides of ? : need the same record type', LIMIT, async () => {
  const two = (b: string, body = 'const c = p ? a : b; return 0n;') =>
    `type A = { value: bigint; name: string }; export function f(a: A, b: ${b}, p: boolean): bigint { ${body} }`;
  await accepted(two('A'));
  await accepted(two('{ name: string; value: bigint }'));
  await accepted(two('{ readonly value: bigint; name: string }'));
  for (const other of ['{ value: bigint }', '{ value: number; name: string }', '{ value: bigint; name: boolean }',
    '{ value: bigint; name: string; more: string }']) {
    const source = two(other);
    const found = await rejected(source, 'UNSUPPORTED_TYPE');
    assert.equal(source.slice(found.rejections[0]!.range!.start, found.rejections[0]!.range!.end), 'p ? a : b', other);
  }
});

test('a field read and a literal each count as one level of nesting', LIMIT, async () => {
  const nested = (levels: number, inner: string) => cell(`return ${'-'.repeat(1)}${'(-'.repeat(levels - 1)}${inner}${')'.repeat(levels - 1)};`);
  await accepted(nested(199, 'a.value'));
  await rejected(nested(200, 'a.value'), 'UNSUPPORTED_SYNTAX');
  const literal = (levels: number) => cell(`const c = { value: ${'(-'.repeat(levels)}1n${')'.repeat(levels)} }; return 0n;`);
  await accepted(literal(199));
  await rejected(literal(200), 'UNSUPPORTED_SYNTAX');
});

test('200 nested levels are accepted and 201 are not', LIMIT, async () => {
  const negated = (levels: number) => fn(`return ${'- '.repeat(levels)}x;`);
  const blocks = (levels: number) => fn(`${'{'.repeat(levels)} return x; ${'}'.repeat(levels)}`);
  const elseIfs = (levels: number) => fn(`${'if (true) return x; else '.repeat(levels)}return y;`);
  const mixed = (levels: number) => fn(`if (true) { return ${'- '.repeat(levels - 1)}x; } return y;`);
  for (const source of [negated, blocks, elseIfs, mixed]) {
    await accepted(source(200));
    const found = await rejected(source(201), 'UNSUPPORTED_SYNTAX');
    assert.equal(found.rejections.length, 1);
  }
  // Parentheses do not count, and a long text of them is no problem.
  await accepted(fn(`return ${'('.repeat(2000)}x${')'.repeat(2000)};`));
  await rejected(negated(5000), 'UNSUPPORTED_SYNTAX');
  // No check may recurse over the whole depth of a long function.
  const chained = await rejected(elseIfs(10_000), 'UNSUPPORTED_SYNTAX');
  assert.match(chained.rejections[0]!.message, /nested/);
});

const NUMBERS: Record<string, string> = {
  arithmetic: num('return -(x + y - x * y / x);'),
  comparisons: num('return x < y === x <= y && x > y !== x >= y || x === y || x !== 0;', 'boolean'),
  conditional: num('return x < 0 ? -x : x;'),
  literals: num('const a = 1_000, b = 0x1F, c = 0o7, d = 0b1, e = .5, g = 5., h = 1e400, i: number = -0; return a + b + c + d + e + g + h + i;'),
  statements: num('let r = x; { let r = 5; r = r + 1; } x = 7; if (r === x) { return r; } return y;'),
  'all three types': 'export function f(n: bigint, p: boolean, r: number): number { if (p && n > 0n) { return r * 0.5; } return r + 1; }',
  alias: 'type Price = number;\nexport function f(x: Price): Price { const y: Price = x; return y; }',
  'parameters named NaN and Infinity': 'export function f(NaN: number, Infinity: number): number { return NaN + Infinity; }',
};

for (const [name, source] of Object.entries(NUMBERS)) {
  test(`accepted number: ${name}`, LIMIT, async () => { await accepted(source); });
}

test('gives the number rules and types', LIMIT, async () => {
  const found = await accepted('export function abs(x: number): number { return x < 0 ? -x : x; }');
  assert.deepEqual(found.rules, ['conditional-number', 'less-number', 'literal-number', 'negate-number', 'return-number']);
  assert.deepEqual(found.parameters, [{ name: 'x', type: 'number' }]);
  assert.equal(found.returnType, 'number');
});

// Everything under "Still refused" of the M2 design.
const REFUSED: [string, 'UNSUPPORTED_SYNTAX' | 'UNSUPPORTED_TYPE' | 'UNSUPPORTED_CALL', string][] = [
  ...['x + 1n', 'x - 1n', 'x * true', 'x / 1n', 'x === 1n', 'x !== false', 'x < true', '1n < x', 'x ? 1 : 2']
    .map((e): [string, 'UNSUPPORTED_TYPE', string] => [e, 'UNSUPPORTED_TYPE', num(`const a = ${e}; return x;`)]),
  ...['!x', 'x && y', 'x || y']
    .map((e): [string, 'UNSUPPORTED_TYPE', string] => [e, 'UNSUPPORTED_TYPE', num(`const a = ${e}; return x;`)]),
  ['a number condition', 'UNSUPPORTED_TYPE', num('if (x) { return x; } return y;')],
  ...['x ** y', '+x', '++x', '--x', 'x++', 'x--', 'x == y', 'x != y',
    'Object.is(x, y)', 'Number.isNaN(x)', 'Number.MAX_VALUE', 'Math.abs(x)', 'NaN', 'Infinity']
    .map((e): [string, 'UNSUPPORTED_SYNTAX', string] => [e, 'UNSUPPORTED_SYNTAX', num(`const a = ${e}; return x;`)]),
  // As a value: as a statement of its own, `x += y` is accepted (doc/viper-ts-updates-design.md).
  ...['+=', '-=', '*=', '/=', '%=']
    .map((o): [string, 'UNSUPPORTED_SYNTAX', string] => [o, 'UNSUPPORTED_SYNTAX', num(`const a = (x ${o} y); return x;`)]),
  ['**=', 'UNSUPPORTED_SYNTAX', num('x **= y; return x;')],
  ['a call of a global', 'UNSUPPORTED_CALL', num('const a = parseFloat(x); return x;')],
  // A string literal is in the subset, so only the call is refused.
  ['parseFloat("1")', 'UNSUPPORTED_CALL', num('const a = parseFloat("1"); return x;')],
  ['a literal type', 'UNSUPPORTED_TYPE', 'export function f(x: 0 | 1): number { return x; }'],
  ['a union', 'UNSUPPORTED_TYPE', 'export function f(x: number | bigint): number { return 0; }'],
  ['an optional parameter', 'UNSUPPORTED_TYPE', 'export function f(x?: number): number { return 0; }'],
  ['a long literal', 'UNSUPPORTED_SYNTAX', num(`return ${'1'.padEnd(10_001, '0')};`)],
];

for (const [name, reasonCode, source] of REFUSED) {
  test(`refused number form: ${name}`, LIMIT, async () => {
    // A run has a callee entry for every call of a name; a global has no function declaration with a body.
    const problem = source.includes('parseFloat') ? 'parseFloat cannot be called' : undefined;
    const found = await check(source, undefined, { problem });
    assert.equal(found.reasonCode, reasonCode, `${source}: ${JSON.stringify(found.rejections)}`);
  });
}

test('a mix gives the ID of the first rule with the syntax and the number of operands', LIMIT, async () => {
  for (const [body, message] of [['return x < 5n;', 'less does not accept number and bigint'],
    ['return 5n - x < 1;', 'subtract does not accept bigint and number']] as const) {
    const found = await rejected(num(body, 'boolean'), 'UNSUPPORTED_TYPE');
    assert.deepEqual(found.rejections.map((r) => r.message), [message]);
  }
});

test('a separated literal that is Infinity is refused only where the compiler would print its name', LIMIT, async () => {
  const source = num('return 1_0e400;');
  assert.equal((await check(source, undefined, { printsSeparatedLiterals: true })).reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.equal((await check(source)).reasonCode, null);
});

// The compiler would crash on the alias's file, so its declaration is never asked for.
test('an alias from a file that starts with a long literal is refused at its use', LIMIT, async () => {
  const source = "import type { T } from './b';\nexport function f(x: T): number { return 0; }";
  const found = await check(source, undefined, { files: { 'b.ts': 'const MAX=1e18;\nexport type T = number;\n' } });
  assert.equal(found.reasonCode, 'UNSUPPORTED_TYPE');
  assert.deepEqual(found.rejections.map((r) => source.slice(r.range!.start, r.range!.end)), ['T']);
  // The type is an alias of number, so the message names the real cause and the alias's file.
  const cause = 'the compiler crashes on a long number at the start of ./b.ts, which declares the type; put a comment in front of the number';
  assert.deepEqual(found.rejections.map((r) => r.message), [cause]);
  // Each use has the message, also through an alias that is not in that file.
  const passed = "import type { T } from './b';\ntype U = T;\nexport function f(x: U, y: T): number { return 0; }";
  const twice = await check(passed, undefined, { files: { 'b.ts': 'const MAX=1e18;\nexport type T = number;\n' } });
  assert.deepEqual(twice.rejections.map((r) => r.message), [cause, cause]);
  const commented = await check(source, undefined, { files: { 'b.ts': '// the limit\nconst MAX=1e18;\nexport type T = number;\n' } });
  assert.equal(commented.reasonCode, null);
});

// Loops and calls (M4 design "Loops" and "Calls"). `f` stands in a project, so that its callees are found and
// checked as in a run.
const G = 'export function g(n: bigint): bigint { return n; }\n';
const P = 'export function p(b: boolean): boolean { return b; }\n';
const BUMP = 'interface Cell { value: bigint; open: boolean }\nexport function bump(a: Cell): bigint { a.value = a.value + 1n; return a.value; }\n';
const W = { bump: { effects: [{ root: 'a', field: 'value', mode: 'write' as const }], invariants: [] } };
const f = (body: string, parameters = 'n: bigint, q: boolean', preamble = G + P) =>
  `${preamble}export function f(${parameters}): bigint {\n${body}\n}\n`;
const cells = (body: string) => f(body, 'n: bigint, a: Cell, b: Cell', BUMP + G);

const LOOPS: Record<string, [body: string, rules: string[]]> = {
  while: ['while (n > 0n) { n = n - 1n; } return n;', ['assign', 'greater', 'literal-bigint', 'return', 'subtract', 'while']],
  'a body without braces': ['while (n > 0n) n = n - 1n; return n;', ['assign', 'greater', 'literal-bigint', 'return', 'subtract', 'while']],
  for: ['for (let i = 0n; i < n; i = i + 1n) { } return n;', ['add', 'assign', 'declare', 'for', 'less', 'literal-bigint', 'return']],
  'a for with two variables': ['for (let i = 0n, j = i; j < n; j = j + 1n) { i = j; } return n;', ['add', 'assign', 'declare', 'for', 'less', 'literal-bigint', 'return']],
  'a for with const': ['for (const c = n; q; ) { } return n;', ['declare', 'for', 'return']],
  'a for that assigns first': ['let i = 0n; for (i = n; i > 0n; i = i - 1n) { } return i;', ['assign', 'declare', 'for', 'greater', 'literal-bigint', 'return', 'subtract']],
  'a for with a condition only': ['for (; q;) { q = false; } return n;', ['assign-boolean', 'for', 'literal-boolean', 'return']],
  'brackets in a for': ['let i = 0n; for (((i = 0n)); ((i < n)); ((i = i + 1n))) { } return i;', ['add', 'assign', 'declare', 'for', 'less', 'literal-bigint', 'return']],
  'loops in a loop and in an if': ['if (q) { while (q) { for (; q;) { q = false; } } } return n;', ['assign-boolean', 'for', 'if', 'literal-boolean', 'return', 'while']],
  'a variable of the for hides an outer one': ['const i = true; for (let i = 0n; i < n; i = i + 1n) { const i = 1n; } return i ? 1n : 0n;',
    ['add', 'assign', 'conditional', 'declare', 'declare-boolean', 'for', 'less', 'literal-bigint', 'literal-boolean', 'return']],
  'a loop before the return': ['while (true) { } return 0n;', ['literal-bigint', 'literal-boolean', 'return', 'while']],
};
for (const [name, [body, rules]] of Object.entries(LOOPS)) {
  test(`accepted loop: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, f(body));
    assert.deepEqual(found.rejections, []);
    assert.deepEqual(found.rules, rules);
  });
}

test('a field write as the update of a for, and a record that the for declares', LIMIT, async (t) => {
  const found = await checked(t, cells('for (let c = a; c.value < n; c.value = c.value + 1n) { } return 0n;'));
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.rules, ['add', 'declare-record', 'for', 'less', 'literal-bigint', 'read-field', 'return', 'write-field']);
});

// Each one is UNSUPPORTED_SYNTAX. The expected text is that of the first rejection.
const IN_LOOPS: Record<string, [body: string, span: string]> = {
  break: ['while (q) { if (q) { break; } } return n;', 'break;'],
  continue: ['for (; q;) { continue; } return n;', 'continue;'],
  return: ['while (q) { return n; } return n;', 'return n;'],
  'return without braces': ['while (q) return n; return n;', 'return n;'],
  label: ['outer: while (q) { } return n;', 'outer: while (q) { }'],
  do: ['do { } while (q); return n;', 'do { } while (q);'],
  'for in': ['for (const k in [n]) { } return n;', 'for (const k in [n]) { }'],
  'for of': ['for (const k of [n]) { } return n;', 'for (const k of [n]) { }'],
  'no condition': ['for (let i = 0n; ; i = i + 1n) { } return n;', 'for (let i = 0n; ; i = i + 1n) { }'],
  var: ['for (var i = 0n; q; ) { } return n;', 'var i = 0n'],
  increment: ['for (let i = 0n; q; n = i++) { } return n;', 'i++'],
  compound: ['for (let i = 0n; q; i ??= 2n) { } return n;', 'i ??= 2n'],
  comma: ['for (let i = 0n; q; i = i + 1n, i = i + 1n) { } return n;', 'i = i + 1n, i = i + 1n'],
  'a call as the update': ['for (; q; g(n)) { } return n;', 'g(n)'],
  'a call as the init': ['for (g(n); q; ) { } return n;', 'g(n)'],
  'brackets around a statement': ['while (q) { (n = 1n); } return n;', '(n = 1n);'],
  'brackets around a call statement': ['(g(n)); return n;', '(g(n));'],
};
for (const [name, [body, span]] of Object.entries(IN_LOOPS)) {
  test(`refused in a loop: ${name}`, LIMIT, async (t) => {
    const source = f(body);
    const found = await checked(t, source);
    assert.equal(found.reasonCode, 'UNSUPPORTED_SYNTAX', JSON.stringify(found.rejections));
    const [{ range }] = found.rejections as unknown as [{ range: { start: number; end: number } }];
    assert.equal(source.slice(range.start, range.end), span);
  });
}

test('a condition of a loop is a boolean, and a for keeps its variables', LIMIT, async (t) => {
  assert.equal((await checked(t, f('while (n) { } return n;'))).reasonCode, 'UNSUPPORTED_TYPE');
  assert.equal((await direct(f('for (let i = 0n; q;) { } return i;'))).reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.equal((await direct(f('for (const i = 0n; q; i = 1n) { } return n;'))).reasonCode, 'UNSUPPORTED_SYNTAX');
  assert.equal((await direct(f('while (q) { } '))).reasonCode, 'MISSING_RETURN');
});

test('a loop is one level of nesting', LIMIT, async (t) => {
  const nested = (levels: number) => f(`${'while (q) '.repeat(levels)}q = false; return n;`);
  const entries = (source: string, levels: number) => ({ f: {
    effects: [], invariants: Array.from({ length: levels }, (_, i) =>
      at(source, source.slice(source.indexOf('while (q) ') + 10 * i, source.indexOf('q = false;') + 10), ['true'], i)),
  } });
  for (const [levels, reasonCode] of [[200, null], [201, 'UNSUPPORTED_SYNTAX']] as const) {
    const source = nested(levels);
    assert.equal((await checked(t, source, entries(source, levels))).reasonCode, reasonCode, String(levels));
  }
});

test('each loop has its span, its condition and update without brackets, and what its invariants can name', LIMIT, async (t) => {
  const source = cells(`let c = a; c = b; const later0 = 1n; n = n;
  { const a = 1n; while (((c.value < n))) { const inside = 1n; } }
  for (let i = 0n; i < n; ((i = i + 1n))) { }
  const later = 2n; return later;`);
  const inner = '{ const inside = 1n; }';
  const contracts = { f: { effects: [], invariants: [
    at(source, `while (((c.value < n))) ${inner}`), at(source, 'for (let i = 0n; i < n; ((i = i + 1n))) { }', ['true'], 1),
  ] } };
  const found = await checked(t, source, contracts);
  assert.deepEqual(found.rejections, []);
  const text = ({ startUtf16, endUtf16 }: { startUtf16: number; endUtf16: number }) => source.slice(startUtf16, endUtf16);
  assert.deepEqual(found.loops.map((loop) => [loop.node.kind, text(loop.span), text(loop.condition), loop.update && text(loop.update)]), [
    [SyntaxKind.WhileStatement, `while (((c.value < n))) ${inner}`, 'c.value < n', null],
    [SyntaxKind.ForStatement, 'for (let i = 0n; i < n; ((i = i + 1n))) { }', 'i < n', 'i = i + 1n'],
  ]);
  const scope = (i: number) => found.loops[i]!.scope.map(({ name, type, parameter, assigned, hidden }) =>
    [name, typeof type === 'string' ? type : [...type.members.keys()], parameter, assigned, ...hidden ? ['hidden'] : []]);
  // The record `a` is hidden by the inner `a`, and keeps its permission all the same. `later` is not declared yet.
  // `open` is not modeled.
  assert.deepEqual(scope(0), [
    ['n', 'bigint', true, true], ['a', ['value'], true, false, 'hidden'], ['b', ['value'], true, false],
    ['c', ['value'], false, true], ['later0', 'bigint', false, false],
    ['a', 'bigint', false, false],
  ]);
  assert.deepEqual(scope(1), [
    ['n', 'bigint', true, true], ['a', ['value'], true, false], ['b', ['value'], true, false], ['c', ['value'], false, true],
    ['later0', 'bigint', false, false], ['i', 'bigint', false, true],
  ]);
});

test('at most 256 record variables are in scope at one loop', LIMIT, async (t) => {
  for (const [more, reasonCode] of [[255, null], [256, 'UNSUPPORTED_SYNTAX']] as const) {
    const locals = Array.from({ length: more }, (_, i) => `const c${i} = a;`).join(' ');
    // The parameter `a` that is never assigned is a root, not a variable: `b` is assigned and counts.
    const source = cells(`b = a; ${locals} while (false) { } return 0n;`);
    const found = await checked(t, source, { f: { effects: [], invariants: [at(source, 'while (false) { }')] } });
    assert.equal(found.reasonCode, reasonCode, String(more));
  }
});

// M4 design "Contracts": the table of problems.
const TWO = `// é €\u{1F600}\n${f('while (q) { q = false; }\nfor (; q;) { }\nreturn n;')}`;
const FIRST = 'while (q) { q = false; }';
const SECOND = 'for (; q;) { }';

test('a loop without an invariant is MISSING_INVARIANT, with the bytes to copy', LIMIT, async (t) => {
  const source = `\uFEFF${TWO}`;
  const written = (loop: string) => {
    const { startByte, endByte } = at(source, loop).loop;
    return `"loop": { "startByte": ${startByte}, "endByte": ${endByte} }`;
  };
  for (const invariants of [[], [at(source, FIRST, [])]]) {
    const found = await checked(t, source, { f: { effects: [], invariants } });
    assert.equal(found.reasonCode, 'MISSING_INVARIANT');
    assert.equal(found.rejections.length, 2);
    for (const [i, loop] of [FIRST, SECOND].entries()) {
      const { message, range } = found.rejections[i]!;
      assert.ok(message.includes(written(loop)), message);
      // The compiler's text is without the byte order mark.
      assert.equal(source.slice(1).slice(range!.start, range!.end), loop);
    }
  }
  const one = await checked(t, source, { f: { effects: [], invariants: [at(source, SECOND)] } });
  assert.deepEqual(one.rejections.map((r) => r.reasonCode), ['MISSING_INVARIANT']);
  const both = await checked(t, source, { f: { effects: [], invariants: [at(source, SECOND), at(source, FIRST, ['true'], 1)] } });
  assert.deepEqual(both.rejections, []);
});

test('an entry that is no loop, and two entries for one loop, are INVALID_CONTRACT', LIMIT, async (t) => {
  const short = at(TWO, FIRST);
  short.loop.endByte--;
  const unknown = await checked(t, TWO, { f: { effects: [], invariants: [short] } });
  assert.equal(unknown.reasonCode, 'INVALID_CONTRACT');
  assert.deepEqual(unknown.rejections.map((r) => [r.reasonCode, r.range && TWO.slice(r.range.start, r.range.end)]),
    [['INVALID_CONTRACT', null], ['INVALID_CONTRACT', FIRST], ['INVALID_CONTRACT', SECOND]]);
  assert.match(unknown.rejections[0]!.message, /invariants\[0\]/);
  assert.match(unknown.rejections[1]!.message, /"loop": \{ "startByte": \d+, "endByte": \d+ \}/);
  const twice = await checked(t, TWO, { f: { effects: [], invariants: [at(TWO, FIRST), at(TWO, SECOND, ['true'], 1), at(TWO, FIRST, ['true'], 2)] } });
  assert.deepEqual(twice.rejections.map((r) => [r.reasonCode, r.range]), [['INVALID_CONTRACT', null]]);
  assert.match(twice.rejections[0]!.message, /invariants\[0\] and invariants\[2\]/);
});

test('the invariants are judged only for a function that is otherwise accepted', LIMIT, async (t) => {
  const source = f('while (q) { break; } return n;');
  const found = await checked(t, source, { f: { effects: [], invariants: [] } });
  assert.deepEqual([...new Set(found.rejections.map((r) => r.reasonCode))], ['UNSUPPORTED_SYNTAX']);
});

test('more than 100 loops without an invariant are counted', LIMIT, async (t) => {
  const found = await checked(t, f(`${'while (q) { } '.repeat(150)} return n;`), { f: { effects: [], invariants: [] } });
  assert.equal(found.rejections.length, 101);
  assert.match(found.rejections[100]!.message, /50 more/);
});

const CALLS: Record<string, string> = {
  'as a value': 'return g(n) + g(g(n));',
  'as a statement': 'g(n); return n;',
  'where a boolean can stand': 'if (p(q) && p(!q)) { return g(n); } return q ? g(1n) : n;',
  'in a declaration, an assignment and a literal': 'const c = g(n); n = g(c); const o = { value: g(n) }; return o.value;',
  'in a loop': 'for (let i = g(0n); p(i < n); i = g(i + 1n)) { g(i); } return n;',
  'with brackets around an argument': 'return g(((n)));',
};
for (const [name, body] of Object.entries(CALLS)) {
  test(`accepted call: ${name}`, LIMIT, async (t) => {
    const found = await checked(t, f(body));
    assert.deepEqual(found.rejections, []);
    assert.ok(found.rules.includes('call') && !found.rules.includes('import-function'));
    assert.ok(found.places.has('call'));
  });
}

test('a callee in another file adds the rule import-function', LIMIT, async (t) => {
  const found = await checked(t, "import { g } from './g.js';\nexport function f(n: bigint): bigint { return g(n); }\n", {},
    { 'src/g.ts': G });
  assert.deepEqual(found.rejections, []);
  assert.deepEqual(found.rules, ['argument', 'call', 'import-function', 'return']);
});

test('record arguments: variables, also twice, a new object, and readonly where the callee writes', LIMIT, async (t) => {
  const found = await checked(t, cells('const c: Cell = { value: 1n, open: true }; bump(c); bump((a)); return bump(b) + bump(b);'), W);
  assert.deepEqual(found.rejections, []);
  const readonly = 'interface R { readonly value: bigint; readonly open: boolean }\n';
  const passed = await checked(t, f('return bump(r);', 'r: R', BUMP + readonly), W);
  assert.deepEqual(passed.rejections, []);
  // The field that the callee writes is modeled in the caller too.
  assert.deepEqual(passed.fields, [{ name: 'value', type: 'bigint' }]);
});

// The reason and the text of the first rejection.
// The check of `f` without the compiler's errors, which a project stops at. Each function of the file that
// is called has its signature.
async function direct(source: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'viper-ts-subset-')));
  try {
    const config = join(dir, 'tsconfig.json');
    writeFileSync(config, '{"compilerOptions":{"strict":true},"files":["a.ts"]}');
    writeFileSync(join(dir, 'a.ts'), source);
    const { program, checker } = (await api.createSnapshot({ openProjects: [config] })).getConfiguredProject(config)!;
    const file = (await program.getSourceFile(join(dir, 'a.ts')))!;
    const target = { readable: () => true, printsSeparatedLiterals: false, runsAsScript: false, runsAsCommonJs: async () => false, packageOf: () => undefined };
    const functions = file.statements.filter((s): s is FunctionDeclaration => s.kind === SyntaxKind.FunctionDeclaration);
    const signatures = new Map<string, CalleeEntry>();
    for (const fn of functions.filter((fn) => fn.name!.text !== 'f')) {
      const check = await checkFunction(file, fn, checker, { effects: [], invariants: [] }, target);
      signatures.set(fn.name!.text, { signature: { target: 0, check, effects: [] } });
    }
    const caller = functions.find((fn) => fn.name!.text === 'f')!;
    const callees = new Map<CallExpression, CalleeEntry>();
    const visit = (node: Node): void => {
      if (node.kind === SyntaxKind.CallExpression) {
        const name = ((node as CallExpression).expression as Identifier).text;
        callees.set(node as CallExpression, signatures.get(name) ?? { problem: `${name} is no target` });
      }
      node.forEachChild(visit);
    };
    visit(caller);
    return await checkFunction(file, caller, checker, { effects: [], invariants: [] }, target, callees);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const BAD_CALLS: Record<string, [body: string, reasonCode: string, span: string, message?: RegExp]> = {
  'a method': ['const o = { value: n }; return o.value(n);', 'UNSUPPORTED_SYNTAX', 'o.value(n)'],
  'a choice of functions': ['return (q ? g : g)(n);', 'UNSUPPORTED_SYNTAX', '(q ? g : g)(n)'],
  'brackets around the name': ['return (g)(n);', 'UNSUPPORTED_SYNTAX', '(g)(n)'],
  'an optional call': ['return g?.(n);', 'UNSUPPORTED_SYNTAX', 'g?.(n)'],
  'new': ['return new g(n);', 'UNSUPPORTED_SYNTAX', 'new g(n)'],
  'a tagged template': ['return g`x`;', 'UNSUPPORTED_SYNTAX', 'g`x`'],
  'a variable': ['const k = 1n; return k(n);', 'UNSUPPORTED_SYNTAX', 'k', /only a function can be called/],
  'a parameter': ['return n(1n);', 'UNSUPPORTED_SYNTAX', 'n'],
  'a later variable': ['const c = g(n); const g = 1n; return c;', 'UNSUPPORTED_SYNTAX', 'g'],
  'a function as an argument': ['return g(g);', 'UNSUPPORTED_SYNTAX', 'g'],
  'a spread': ['return g(...[n]);', 'UNSUPPORTED_SYNTAX', '...[n]'],
  undefined: ['return g(undefined);', 'UNSUPPORTED_TYPE', 'undefined'],
  'too few arguments': ['return g();', 'UNSUPPORTED_SYNTAX', 'g()'],
  'another type': ['return g(q);', 'UNSUPPORTED_TYPE', 'q'],
  'a boolean from a callee where a bigint stands': ['return p(q);', 'UNSUPPORTED_TYPE', 'p(q)'],
};
for (const [name, [body, reasonCode, span, message]] of Object.entries(BAD_CALLS)) {
  test(`refused call: ${name}`, LIMIT, async () => {
    const source = f(body);
    const found = await direct(source);
    assert.equal(found.reasonCode, reasonCode, JSON.stringify(found.rejections));
    const [{ range, message: said }] = found.rejections as unknown as [{ range: { start: number; end: number }; message: string }];
    assert.equal(source.slice(range.start, range.end), span);
    if (message) assert.match(said, message);
  });
}

test('a literal or a choice of records as an argument is refused', LIMIT, async (t) => {
  for (const body of ['return bump({ value: 1n, open: true });', 'return bump(n > 0n ? a : b);']) {
    assert.equal((await checked(t, cells(body), W)).reasonCode, 'UNSUPPORTED_SYNTAX', body);
  }
});

test('a callee with a problem or without a signature gives the call no type and no further message', LIMIT, async () => {
  const source = fn('const c = h(x); let d = h(c) + 1n; h(h(d)); if (h(x)) { return h(y); } return c.value;');
  const run = async (entry: { problem: string } | { refused: number }) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'viper-ts-subset-')));
    try {
      writeFileSync(join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true},"files":["a.ts"]}');
      writeFileSync(join(dir, 'a.ts'), source);
      const { program, checker } = (await api.createSnapshot({ openProjects: [join(dir, 'tsconfig.json')] })).getConfiguredProject(join(dir, 'tsconfig.json'))!;
      const file = (await program.getSourceFile(join(dir, 'a.ts')))!;
      const found = file.statements[0] as FunctionDeclaration;
      const callees = new Map<CallExpression, typeof entry>();
      const visit = (node: Node): void => {
        if (node.kind === SyntaxKind.CallExpression) callees.set(node as CallExpression, entry);
        node.forEachChild(visit);
      };
      visit(found);
      return await checkFunction(file, found, checker, { effects: [], invariants: [] },
        { readable: () => true, printsSeparatedLiterals: false, runsAsScript: false, runsAsCommonJs: async () => false, packageOf: () => undefined }, callees);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  assert.deepEqual((await run({ refused: 1 })).rejections, []);
  const found = await run({ problem: 'h cannot be called' });
  assert.equal(found.reasonCode, 'UNSUPPORTED_CALL');
  assert.deepEqual(found.rejections.map((r) => [r.reasonCode, r.message]), Array(6).fill(['UNSUPPORTED_CALL', 'h cannot be called']));
  // A call without an entry is a defect of Viper-TS.
  await assert.rejects(check(fn('return h(x);')), TypeError);
});

test('a function with a missing or a wrong invariant keeps its signature, so that its callers have one', LIMIT, async (t) => {
  const source = f('a.value = n; while (q) { q = false; } return n;', 'n: bigint, q: boolean, a: Cell', BUMP);
  const effects = [{ root: 'a', field: 'value', mode: 'write' as const }];
  for (const [invariants, reasonCode] of [[[], 'MISSING_INVARIANT'], [[at(source, 'return n;')], 'INVALID_CONTRACT']] as const) {
    const found = await checked(t, source, { f: { effects, invariants: [...invariants] } });
    assert.equal(found.reasonCode, reasonCode);
    assert.equal(found.returnType, 'bigint');
    assert.deepEqual(found.parameters, [
      { name: 'n', type: 'bigint' }, { name: 'q', type: 'boolean' }, { name: 'a', type: 'record', fields: [{ name: 'value', type: 'bigint' }] },
    ]);
  }
});
