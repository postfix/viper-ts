// Regression tests for the 22 frontend defects identified by the deep hunt.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { DIRECT } from '../../src/confine.ts';
import { checkClauses, parseClauses, type TargetContract } from '../../src/frontend/contracts.ts';
import { crashesCompiler } from '../../src/frontend/precheck.ts';
import { openProject } from '../../src/frontend/project.ts';
import { SnapshotError, SourceSnapshot } from '../../src/frontend/snapshot.ts';
import { checkFunction, type Extensions, type Parameter } from '../../src/frontend/subset.ts';
import { at, checked, clause, project } from './helpers/loops.ts';
import { check, folder, MODULE, opened, tsconfig } from './helpers/project.ts';

const LIMIT = { timeout: 600_000 };
const RECORD_ARRAYS: Extensions = { arrays: true, recordArrays: true };
const LIB = join(import.meta.dirname, '../../node_modules/@typescript/typescript-linux-x64/lib');

async function checkTargetClauses(
  contract: Pick<TargetContract, 'requires' | 'ensures' | 'effects' | 'invariants'>,
  parameters: Parameter[],
  extra: Omit<Parameters<typeof checkClauses>[1], 'parameters'>,
  loops: Parameters<typeof checkClauses>[3] = [],
) {
  const full: TargetContract = { file: 'src/main.ts', symbol: 'f', ...contract };
  const allClauses = [...contract.requires, ...contract.ensures, ...contract.invariants.flatMap((i) => i.clauses)];
  const parsed = await parseClauses(allClauses, DIRECT);
  return checkClauses(full, { parameters, ...extra }, parsed, loops);
}

// 1. src-frontend-c1-p1-01: direct a.field on record[] parameter rejected even with element-field effect
test('c1-p1-01: direct field access on record[] parameter is rejected in clauses', LIMIT, async () => {
  const parameters: Parameter[] = [
    { name: 'a', type: 'array', element: 'record', fields: [{ name: 'x', type: 'number' }] },
  ];
  const contract: Pick<TargetContract, 'requires' | 'ensures' | 'effects' | 'invariants'> = {
    requires: [clause('a.x > 0', 'requires[0]')],
    ensures: [],
    effects: [{ root: 'a', elements: true, field: 'x', mode: 'read' }],
    invariants: [],
  };
  const result = await checkTargetClauses(contract, parameters, { returnType: 'number' });
  assert.equal(result.rejections.length, 1);
  assert.match(result.rejections[0]!.message, /a is not a record/);
});

// 2. src-frontend-c1-p3-01: loop-scoped locals shadowing globals rejected inside old(...)
test('c1-p3-01: loop-scoped locals shadowing globals are rejected inside old()', LIMIT, async (t) => {
  for (const [name, decl, expr] of [
    ['NaN', 'const NaN = 1;', 'old(NaN) === 1'],
    ['Infinity', 'const Infinity = 1;', 'old(Infinity) === 1'],
    ['undefined', 'const undefined = 1;', 'old(undefined) === 1'],
    ['Math', 'const Math = 1;', 'old(Math.abs(x)) === 1'],
    ['Number', 'const Number = 1;', 'old(Number.isNaN(x))'],
    ['Object', 'const Object = 1;', 'old(Object.is(x, x))'],
  ] as const) {
    const loop = `while (i < 1) { i = i + 1; }`;
    const source = `export function f(x: number): number {\n  ${decl}\n  let i = 0;\n  ${loop}\n  return x;\n}`;
    const inv = at(source, loop, [expr]);
    const openedProj = await project(t, source);
    const fnCheck = await check(openedProj, { f: { effects: [], invariants: [inv] } });
    assert.deepEqual(fnCheck.rejections, [], `${name}: body check failed: ${JSON.stringify(fnCheck.rejections)}`);
    const contract: Pick<TargetContract, 'requires' | 'ensures' | 'effects' | 'invariants'> = {
      requires: [],
      ensures: [],
      effects: [],
      invariants: [inv],
    };
    const res = await checkTargetClauses(contract, fnCheck.parameters, {
      returnType: fnCheck.returnType!,
      math: true,
      globals: ['NaN', 'Infinity', 'Number.isNaN', 'Object.is'],
    }, fnCheck.loops);
    assert.ok(res.rejections.length > 0, `${name}: expected rejection for old() on shadowed local`);
  }
});

// 3. src-frontend-c1-p3-02: quantifier-bound Number and Object are rejected
test('c1-p3-02: quantifier cannot bind Number or Object', LIMIT, async () => {
  const parameters: Parameter[] = [
    { name: 'a', type: 'array', element: 'number' },
  ];
  for (const [name, expr] of [
    ['Number', 'forall(Number, 0, a.length, Number.isNaN(a[Number]))'],
    ['Object', 'forall(Object, 0, a.length, Object.is(a[Object], 0))'],
  ] as const) {
    const contract: Pick<TargetContract, 'requires' | 'ensures' | 'effects' | 'invariants'> = {
      requires: [clause(expr, 'requires[0]')],
      ensures: [],
      effects: [{ root: 'a', elements: true, mode: 'read' }],
      invariants: [],
    };
    const res = await checkTargetClauses(contract, parameters, {
      returnType: 'boolean',
      globals: ['Number.isNaN', 'Object.is'],
    });
    assert.ok(res.rejections.length > 0, `${name}: expected quantifier binder rejection`);
    assert.match(res.rejections[0]!.message, new RegExp(`${name} is already a name here`));
  }
});

// 4. src-frontend-c1-p2-01 & src-frontend-c2-p2-02: record[] parameter .length allowed in quantifier bounds
test('c1-p2-01 / c2-p2-02: record[] parameter .length is accepted in quantifier bounds', LIMIT, async () => {
  const parameters: Parameter[] = [
    { name: 'a', type: 'array', element: 'record', fields: [{ name: 'v', type: 'number' }] },
  ];
  const contract: Pick<TargetContract, 'requires' | 'ensures' | 'effects' | 'invariants'> = {
    requires: [clause('forall(i, 0, a.length, a[i].v >= 0)', 'requires[0]')],
    ensures: [],
    effects: [{ root: 'a', elements: true, field: 'v', mode: 'read' }],
    invariants: [],
  };
  const res = await checkTargetClauses(contract, parameters, { returnType: 'number' });
  assert.deepEqual(res.rejections, []);
});

// 5. src-frontend-c2-p2-03: record field sharing quantifier index name in b[r.i] is accepted
test('c2-p2-03: record field sharing quantifier index name is not mistaken for bound variable', LIMIT, async () => {
  const parameters: Parameter[] = [
    { name: 'a', type: 'array', element: 'number' },
    { name: 'b', type: 'array', element: 'number' },
    { name: 'r', type: 'record', fields: [{ name: 'i', type: 'number' }] },
  ];
  const contract: Pick<TargetContract, 'requires' | 'ensures' | 'effects' | 'invariants'> = {
    requires: [clause('forall(i, 0, a.length, a[i] === b[r.i])', 'requires[0]')],
    ensures: [],
    effects: [
      { root: 'a', elements: true, mode: 'read' },
      { root: 'b', elements: true, mode: 'read' },
      { root: 'r', field: 'i', mode: 'read' },
    ],
    invariants: [],
  };
  const res = await checkTargetClauses(contract, parameters, { returnType: 'number' });
  assert.deepEqual(res.rejections, []);
});

// 6. src-frontend-c3-p1-01: parenthesized null and undefined union members accepted
test('c3-p1-01: parenthesized null and undefined union members are accepted', LIMIT, async (t) => {
  const source = `
    export function f(x: number | (null), y: string | (undefined)): number | (null) {
      if (x === null || y === undefined) return null;
      return x;
    }
  `;
  const res = await checked(t, source);
  assert.deepEqual(res.rejections, []);
});

// 7. src-frontend-c3-p3-01: record field string-literal union exceeding MAX_LITERALS is rejected when modeled
test('c3-p3-01: record field literal union exceeding MAX_LITERALS is rejected when modeled', LIMIT, async (t) => {
  const many = Array.from({ length: 101 }, (_, i) => `'k${i}'`).join(' | ');
  const source = `
    type Big = { tag: ${many}; ok: number };
    export function f(r: Big): string {
      return r.tag;
    }
  `;
  const res = await checked(t, source, { f: { effects: [{ root: 'r', field: 'tag', mode: 'read' }], invariants: [] } });
  assert.ok(res.rejections.length > 0, 'expected >100 string literal union field to be rejected when modeled');

  // Unmodeled >100 string literal union field does not block modeling another field
  const sourceUnmodeled = `
    type Big = { tag: ${many}; ok: number };
    export function f(r: Big): number {
      return r.ok;
    }
  `;
  const resOk = await checked(t, sourceUnmodeled, { f: { effects: [{ root: 'r', field: 'ok', mode: 'read' }], invariants: [] } });
  assert.deepEqual(resOk.rejections, []);
});

// 8. src-frontend-c3-p1-03: export type * does not trigger false runtime replacement rejection
test('c3-p1-03: export type * does not cause false replacement rejection for erased type alias', LIMIT, async (t) => {
  const source = `
    export type * from './other.js';
    export type then = number;
    export function f(x: bigint): bigint { return x; }
  `;
  const res = await checked(t, source, {}, { 'src/other.ts': 'export type X = number;\n' });
  assert.deepEqual(res.rejections, []);
});

// 9. src-frontend-c3-p3-02: exporting target as then / "module.exports" is rejected
test('c3-p3-02: aliasing target as then or "module.exports" is rejected', LIMIT, async (t) => {
  for (const [label, source, sym] of [
    ['alias as then', 'export function f(x: bigint): bigint { return x; }\nexport { f as then };', 'f'],
    ['alias as module.exports', 'export function f(x: bigint): bigint { return x; }\nexport { f as "module.exports" };', 'f'],
  ] as const) {
    const p = await project(t, source);
    const res = await check(p, {}, sym);
    assert.equal(res.reasonCode, 'UNSUPPORTED_SYNTAX', label);
    assert.ok(res.rejections.some((r) => /then|"module\.exports"/.test(r.message)), `${label}: ${JSON.stringify(res.rejections)}`);
  }
});

// 10. src-frontend-c3-p1-02: verifyUnchanged() detects newly added files in cached directories
test('c3-p1-02: verifyUnchanged detects newly added directory entries', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'viper-ts-snap-dir-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'app/src'), { recursive: true });
  writeFileSync(join(dir, 'app/src/a.ts'), 'export const a = 1;\n');
  const snapshot = new SourceSnapshot(join(dir, 'app'), LIB);
  const fs = snapshot.callbacks as { [K in keyof typeof snapshot.callbacks]: (path: any) => any };
  const entries = fs.getAccessibleEntries(join(dir, 'app/src'));
  assert.deepEqual(entries.files, ['a.ts']);
  // Add a new file after listing
  writeFileSync(join(dir, 'app/src/b.ts'), 'export const b = 2;\n');
  assert.throws(
    () => snapshot.verifyUnchanged(),
    (err: unknown) => err instanceof SnapshotError && err.reasonCode === 'SOURCE_CHANGED',
  );
});

// 11. src-frontend-c3-p3-04: a[i].length checks element expression only once
test('c3-p3-04: record-array element .length field is checked only once', LIMIT, async () => {
  const parameters: Parameter[] = [
    { name: 'a', type: 'array', element: 'record', fields: [{ name: 'length', type: 'number' }] },
    { name: 'i', type: 'number' },
  ];
  // Missing element effect on `a` should produce a single rejection, not duplicate rejections.
  const contract: Pick<TargetContract, 'requires' | 'ensures' | 'effects' | 'invariants'> = {
    requires: [clause('a[i].length > 0', 'requires[0]')],
    ensures: [],
    effects: [],
    invariants: [],
  };
  const res = await checkTargetClauses(contract, parameters, { returnType: 'number' });
  const elementRejections = res.rejections.filter((r) => r.message.includes('a[...] needs'));
  assert.equal(elementRejections.length, 1, JSON.stringify(res.rejections));
});

// 12. src-frontend-c3-p1-04: forwarding record[] parameter to callee that modeled an extra field without effect
test('c3-p1-04: forwarding record[] to callee with extra modeled field succeeds', LIMIT, async (t) => {
  const source = `
    interface Item { x: number; y: number }
    export function callee(a: Item[], other: Item): number {
      return a[0]!.x + other.y;
    }
    export function f(a: Item[], other: Item): number {
      return callee(a, other);
    }
  `;
  const contracts = {
    callee: {
      effects: [
        { root: 'a', elements: true as const, field: 'x', mode: 'read' as const },
        { root: 'other', field: 'y', mode: 'read' as const },
      ],
      invariants: [],
    },
    f: {
      effects: [
        { root: 'a', elements: true as const, field: 'x', mode: 'read' as const },
        { root: 'other', field: 'y', mode: 'read' as const },
      ],
      invariants: [],
    },
  };
  const res = await checked(t, source, contracts, {}, RECORD_ARRAYS);
  assert.deepEqual(res.rejections, []);
});

// 14. src-frontend-c3-p2-03: standalone Number.*/Object.is statements are accepted
test('c3-p2-03: standalone Number and Object builtin statements are accepted', LIMIT, async (t) => {
  const source = `
    export function f(x: number, y: number): number {
      Number.isNaN(x);
      Number.isFinite(x);
      Object.is(x, y);
      return x;
    }
  `;
  const res = await checked(t, source);
  assert.deepEqual(res.rejections, []);
});

// 15. src-frontend-c3-p2-01: string literal containing @ts-ignore is not rejected by checkFunction
test('c3-p2-01: string literal containing @ts-ignore in target file is accepted', LIMIT, async (t) => {
  const source = `
    export function f(): string {
      return '// @ts-ignore @ts-expect-error @ts-nocheck';
    }
  `;
  const res = await checked(t, source);
  assert.deepEqual(res.rejections, []);
  // Real comments are still rejected
  const real = await checked(t, '// @ts-ignore\nexport function f(): bigint { return 1n; }\n');
  assert.match(real.rejections.map(({ message }) => message).join(), /hides type errors with @ts-ignore/);
});

// 16. src-frontend-c2-p1-01: verify TS 7.1.2 outDir without rootDir (noEmit: true) matches outputOf
test('c2-p1-01: outDir without rootDir matches TS 7.1.2 default emit root', LIMIT, async (t) => {
  const root = folder(t, {
    'package.json': '{"type":"module"}',
    'tsconfig.json': JSON.stringify({
      compilerOptions: { strict: true, target: 'es2022', module: 'nodenext', outDir: 'dist', noEmit: true, types: [] },
      include: ['src'],
    }),
    'src/main.ts': 'export function f(x: bigint): bigint { return x + 1n; }\n',
  });
  const p = await opened(t, root);
  const target = await p.target('src/main.ts', 'f');
  assert.equal(target.node.getSourceFile().fileName.endsWith('src/main.ts'), true);
});

// 17. src-frontend-c2-p2-01: string literal containing "// @ts-ignore" in dependency file is not rejected
test('c2-p2-01: string literal with @ts-ignore in cross-file dependency is accepted', LIMIT, async (t) => {
  const res = await checked(t,
    `import { helper } from './dep.js';\nexport function f(x: bigint): bigint { return helper(x); }\n`,
    {},
    {
      'src/dep.ts': `const note = "// @ts-ignore";\nexport function helper(x: bigint): bigint { return x; }\n`,
    },
  );
  assert.deepEqual(res.rejections, []);
});

// 18. src-frontend-c2-p3-01: .cts and jsx:"preserve" .tsx outputs (.cjs/.jsx) prune erased imports
test('c2-p3-01: erased imports in .cts and jsx:preserve .tsx files are pruned in calledEarly', LIMIT, async (t) => {
  const root = folder(t, {
    'package.json': '{"type":"module"}',
    'tsconfig.json': tsconfig({ jsx: 'preserve' }),
    'src/main.ts': `
      export type T = number;
      export const K = 5n;
      export function f(x: bigint): bigint { return x + K; }
    `,
    'src/missing-cjs.d.ts': 'export {};\n',
    'src/missing-tsx.d.ts': 'export {};\n',
    'src/consumer.cts': `
      import { T } from './main.js';
      import './missing-cjs.js';
      export const x: T = 1;
    `,
    'src/view.tsx': `
      import { T } from './main.js';
      import './missing-tsx.js';
      export const v: T = 2;
    `,
  });
  const p = await opened(t, root);
  const res = await check(p, {}, 'f', 'src/main.ts', new Set(), { constants: true });
  assert.deepEqual(res.rejections, []);
});

// 19. src-frontend-c2-p1-04: erased inline type import in constant-defining module is skipped in closedProblem
test('c2-p1-04: inline type-only import from package in constant module is accepted', LIMIT, async (t) => {
  const root = folder(t, {
    'package.json': '{"type":"module"}',
    'tsconfig.json': tsconfig(),
    'node_modules/pkg/package.json': '{"name":"pkg","type":"module","types":"index.d.ts"}',
    'node_modules/pkg/index.d.ts': 'export type Tag = number;\n',
    'src/k.ts': `import { type Tag } from 'pkg';\nexport const N = 42n;\nexport type Local = Tag;\n`,
    'src/main.ts': `import { N } from './k.js';\nexport function f(x: bigint): bigint { return x + N; }\n`,
  });
  const p = await opened(t, root);
  const res = await check(p, {}, 'f', 'src/main.ts', new Set(), { constants: true });
  assert.deepEqual(res.rejections, []);
});

// 20. src-frontend-c2-p3-02: calledEarly prunes erased edges and recomputes reachability before rejecting unread imports
test('c2-p3-02: calledEarly recomputes reachability after pruning erased edges', LIMIT, async (t) => {
  const root = folder(t, {
    'package.json': '{"type":"module"}',
    'tsconfig.json': tsconfig(),
    'src/main.ts': `
      export type T = number;
      export const K = 7n;
      export function f(x: bigint): bigint { return x + K; }
    `,
    'src/unfollowable-direct.d.ts': 'export {};\n',
    'src/unfollowable-leaf.d.ts': 'export {};\n',
    // Direct erased caller that also has an unfollowable import
    'src/direct.ts': `
      import { T } from './main.js';
      import './unfollowable-direct.js';
      export const a: T = 1;
    `,
    // Transitive: bridge has erased import of main and runtime import of leaf, which has unfollowable import
    'src/bridge.ts': `
      import { T } from './main.js';
      import { leaf } from './leaf.js';
      export const b: T = leaf;
    `,
    'src/leaf.ts': `
      import './unfollowable-leaf.js';
      export const leaf = 2;
    `,
  });
  const p = await opened(t, root);
  const res = await check(p, {}, 'f', 'src/main.ts', new Set(), { constants: true });
  assert.deepEqual(res.rejections, []);
});

// 21. src-frontend-c2-p1-02: crashesCompiler handles regex literals safely
test('c2-p1-02: crashesCompiler does not mistake regex digits for numeric literals', () => {
  assert.equal(crashesCompiler('/1e20/'), false);
  assert.equal(crashesCompiler('const r = /1e20/g;'), false);
  assert.equal(crashesCompiler('return /1e20/;'), false);
  assert.equal(crashesCompiler('`a${x}1e20`'), false);
  // Real dangerous numeric literals at start of file are still caught
  assert.equal(crashesCompiler('1e20'), true);
  assert.equal(crashesCompiler('a / 1e20'), true);
  assert.equal(crashesCompiler('f() / 1e20'), true);
});

// 22. src-frontend-c2-p1-03. A known loss: a stored 'constructor' text is refused, as it can become a key in code
// that nothing here follows.
test('c2-p1-03: a stored "constructor" text refuses Number/Object analysis', LIMIT, async (t) => {
  const stored = await project(t,
    `export function f(x: number): boolean { return Number.isNaN(x); }\n`,
    { 'src/other.ts': `export const label = 'constructor';\n` },
  );
  const storedTarget = await stored.target('src/main.ts', 'f');
  assert.deepEqual(await stored.analyze(() => storedTarget.changeOf('Number')), { file: 'src/other.ts', line: 1 });
  const compared = await project(t,
    `export function f(x: number): boolean { return Number.isNaN(x); }\n`,
    { 'src/other.ts': `export const is = (name: string) => name === 'constructor';\n` },
  );
  const comparedTarget = await compared.target('src/main.ts', 'f');
  assert.equal(await compared.analyze(() => comparedTarget.changeOf('Number')), undefined);
  assert.equal(await compared.analyze(() => comparedTarget.changeOf('Object')), undefined);

  // Property key access x['constructor'] is still rejected
  const badProj = await project(t,
    `export function f(x: number): boolean { return Number.isNaN(x); }\n`,
    { 'src/other.ts': `export const c = (0 as any)['constructor'];\n` },
  );
  const badTarget = await badProj.target('src/main.ts', 'f');
  const change = await badProj.analyze(() => badTarget.changeOf('Number'));
  assert.equal(change?.file, 'src/other.ts');
});
