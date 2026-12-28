// Regression tests for deep-hunt defects in src/lower/ and src/silver/.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ViperPosition } from '../../src/evidence/receipt.ts';
import { countersOf } from '../../src/lower/counters.ts';
import { inTemporaries } from '../../src/lower/temporaries.ts';
import { emitPrecondition, emitProgram } from '../../src/silver/emit.ts';
import { semanticsText } from '../../src/silver/map.ts';
import { textProblem } from '../../src/silver/text.ts';
import { numberBits } from '../../src/values.ts';
import { lowerControl } from './fixtures/controlled.ts';

const LIMIT = { timeout: 600_000 };

const EXT = { taggedArrays: true, recordArrays: true };

function sliceAt(text: string, { startLine, startColumn, endLine, endColumn }: ViperPosition): string {
  assert.equal(startLine, endLine);
  return text.split('\n')[startLine - 1]!.slice(startColumn - 1, endColumn - 1);
}

// src-lower-p1-01: countersOf must not share one mutable temporaries map across if-branches.
test('src-lower-p1-01: conditional initializer reading an array element is not classified as its else-arm literal', LIMIT, async () => {
  const [fn] = await lowerControl(
    `export function f(a: number[], cond: boolean): number {
      let i = cond ? a[0]! : 0;
      while (i < a.length) {
        const v = a[i]!;
        i++;
      }
      return i;
    }`,
    [{ symbol: 'f', effects: ['r a.[]'], invariants: [['true']] }],
  );
  const { body } = inTemporaries(fn!.body);
  const counters = countersOf(fn!, body);
  assert.equal(counters.values.size, 0, 'conditional initializer must not be classified as a counter');

  const program = emitProgram(fn!);
  assert.equal(textProblem(program.text, fn!), undefined);
  assert.ok(!program.text.includes('invariant js_ix_rep('), program.text);
});

// src-silver-p3-01: conditional tagged-element expressions in clauses must bind slots inside their guarding branch.
test('src-silver-p3-01: conditional tagged-element expressions in clauses keep js_ix_slot_checked inside the guarded branch', LIMIT, async () => {
  const [fn] = await lowerControl(
    `export function f(a: (number | null)[], cond: boolean): number {
      return 0;
    }`,
    [{
      symbol: 'f',
      effects: ['r a.[]'],
      requires: [
        '(cond ? a[0] : null) === 1',
        '(cond ? a[0] : 0)! === 1',
        'Number.isNaN(cond ? a[0] : 0)',
      ],
      refused: true,
    }],
    EXT,
  );
  const program = emitProgram(fn!);
  assert.equal(textProblem(program.text, fn!), undefined);
  const reqLines = program.text.split('\n').filter((line) => line.includes('js_ix_slot_checked(v0_a, 0)'));
  assert.equal(reqLines.length, 3, program.text);
  for (const line of reqLines) {
    const condAt = line.indexOf('v1_cond ? ');
    const slotAt = line.indexOf('let js_checked_slot_');
    assert.ok(condAt >= 0 && slotAt > condAt, `expected js_ix_slot_checked strictly inside v1_cond ? branch, got: ${line}`);
  }

  // Pairing a direct slot with a conditional slot on either side binds the direct slot exactly once
  // outside the conditional and keeps the conditional slot strictly inside its guarding branch.
  const [paired] = await lowerControl(
    `export function g(a: (number | null)[], b: (number | null)[], cond: boolean): number {
      return 0;
    }`,
    [{
      symbol: 'g',
      effects: ['r a.[]', 'r b.[]'],
      requires: [
        'a[0] === (cond ? b[0] : null)',
        '(cond ? a[0] : null) === b[0]',
      ],
      refused: true,
    }],
    EXT,
  );
  const pairedProgram = emitProgram(paired!);
  assert.equal(textProblem(pairedProgram.text, paired!), undefined);
  const req0 = pairedProgram.text.split('\n').find((l) => l.includes('js_ix_slot_checked(v0_a, 0)') && l.includes('js_ix_slot_checked(v1_b, 0)'))!;
  assert.ok(req0, pairedProgram.text);
  const reqLinesPaired = pairedProgram.text.split('\n').filter((l) => l.includes('v2_cond ? '));
  assert.equal(reqLinesPaired.length, 2, pairedProgram.text);
  // First clause: a[0] bound once before v2_cond ?, b[0] bound once after v2_cond ?.
  assert.equal(reqLinesPaired[0]!.match(/js_ix_slot_checked\(v0_a, 0\)/g)?.length, 1);
  assert.equal(reqLinesPaired[0]!.match(/js_ix_slot_checked\(v1_b, 0\)/g)?.length, 1);
  assert.ok(reqLinesPaired[0]!.indexOf('js_ix_slot_checked(v0_a, 0)') < reqLinesPaired[0]!.indexOf('v2_cond ? '));
  assert.ok(reqLinesPaired[0]!.indexOf('js_ix_slot_checked(v1_b, 0)') > reqLinesPaired[0]!.indexOf('v2_cond ? '));
  // Second clause: b[0] bound once before v2_cond ?, a[0] bound once after v2_cond ?.
  assert.equal(reqLinesPaired[1]!.match(/js_ix_slot_checked\(v1_b, 0\)/g)?.length, 1);
  assert.equal(reqLinesPaired[1]!.match(/js_ix_slot_checked\(v0_a, 0\)/g)?.length, 1);
  assert.ok(reqLinesPaired[1]!.indexOf('js_ix_slot_checked(v1_b, 0)') < reqLinesPaired[1]!.indexOf('v2_cond ? '));
  assert.ok(reqLinesPaired[1]!.indexOf('js_ix_slot_checked(v0_a, 0)') > reqLinesPaired[1]!.indexOf('v2_cond ? '));
  // Each clause produces exactly 2 contract_index obligations (4 total across the 2 clauses).
  const idxObls = pairedProgram.obligations.filter((o) => o.kind === 'contract_index');
  assert.equal(idxObls.length, 4, `expected 4 contract_index obligations, got ${idxObls.length}`);
});

// src-silver-p1-01: fractional number literal in quantifier bound must be wrapped in JSNumber.
test('src-silver-p1-01: fractional literal argument in callee quantifier bound wraps bits in JSNumber', LIMIT, async () => {
  const [, caller] = await lowerControl(
    `export function g(a: bigint[], n: number): bigint {
      return 0n;
    }
    export function f(a: bigint[]): bigint {
      return g(a, 1.5);
    }`,
    [
      { symbol: 'g', effects: ['r a.[]'], requires: ['forall(i, 0, n, a[i] >= 0n)'] },
      { symbol: 'f', effects: ['r a.[]'] },
    ],
  );
  const program = emitProgram(caller!);
  assert.equal(textProblem(program.text, caller!), undefined);
  const bits = String(numberBits(1.5));
  assert.ok(program.text.includes(`js_ix_bound(js_num(js_bits64(${bits})))`), program.text);
  assert.ok(!program.text.includes(`js_ix_bound(${bits})`), program.text);
});

// src-silver-p2-02: record-element-read loop line must not double-parenthesize when roots is empty.
test('src-silver-p2-02: record-element-read loop invariant omits redundant inner parens when roots is empty', LIMIT, async () => {
  const [fn] = await lowerControl(
    `export interface R { x: bigint }
    export function f(xs: R[]): bigint {
      const r: R = { x: 1n };
      const ys: R[] = [r];
      let i = 0n;
      while (i < 1n) {
        i++;
      }
      return ys[0]!.x;
    }`,
    [{ symbol: 'f', invariants: [['ys[0].x >= 0n']] }],
    EXT,
  );
  const program = emitProgram(fn!);
  assert.equal(textProblem(program.text, fn!), undefined);
  const line = program.text.split('\n').find((l) => l.includes('invariant') && l.includes('!= v0_xs'));
  assert.ok(line, program.text);
  assert.ok(!line.includes('(('), `unexpected double parentheses in: ${line}`);
  const frameObligations = program.obligations.filter(
    (o) => (o.kind === 'loop_frame_entry' || o.kind === 'loop_frame_kept')
      && sliceAt(program.text, o.silverSpan).includes('!= v0_xs'),
  );
  assert.equal(frameObligations.length, 2);
  for (const o of frameObligations) {
    const text = sliceAt(program.text, o.silverSpan);
    assert.ok(!text.startsWith('(') && !text.endsWith(')'), `span should not include outer parens: ${text}`);
  }
});

// src-silver-p3-02: top-level narrow and Number.* clauses over tagged elements/element-fields strip outer parens in mark().
test('src-silver-p3-02: top-level narrow and Number.* clauses over tagged elements align obligation end column', LIMIT, async () => {
  const [f1Base, f2Base, f3] = await lowerControl(
    `export interface R { flag: boolean | null }
    export function f1(a: (boolean | null)[]): bigint { return 0n; }
    export function f2(rs: R[]): bigint { return 0n; }
    export function f3(b: (number | null)[], cond: boolean): bigint { return 0n; }`,
    [
      { symbol: 'f1', effects: ['r a.[]'], ensures: ['a[0] === true'] },
      { symbol: 'f2', effects: ['r rs.[].flag'], ensures: ['rs[0].flag === true'], refused: true },
      { symbol: 'f3', effects: ['r b.[]'], ensures: ['Number.isNaN(b[0])', 'Number.isNaN(cond ? b[0] : null)'], refused: true },
    ],
    EXT,
  );
  // Build top-level narrow clauses over the lowered element / element-field operands.
  const narrowClause = (fn: typeof f1Base) => {
    const eq = fn!.ensures[0]!.expression;
    assert.equal(eq.kind, 'binary');
    return {
      ...fn!,
      ensures: [{
        ...fn!.ensures[0]!,
        expression: { kind: 'narrow' as const, type: 'boolean' as const, operand: eq.left, span: eq.span },
      }],
    };
  };
  const f1 = narrowClause(f1Base);
  const f2 = narrowClause(f2Base);

  for (const fn of [f1, f2, f3!]) {
    const program = emitProgram(fn);
    assert.equal(textProblem(program.text, fn), undefined);

    const postconditions = program.obligations.filter((o) => o.kind === 'postcondition');
    assert.ok(postconditions.length >= 1);
    for (const post of postconditions) {
      const span = sliceAt(program.text, post.silverSpan);
      assert.ok(
        span.startsWith('let js_checked_slot_') || span.startsWith('v1_cond ? '),
        `expected span to start with let or guarded conditional: ${span}`,
      );
      // Balanced parens: stripping opening '(' must also strip matching closing ')'.
      let depth = 0;
      for (const ch of span) {
        if (ch === '(') depth++;
        else if (ch === ')') depth--;
      }
      assert.equal(depth, 0, `unbalanced parens in postcondition span: ${span}`);
    }
  }

  // Inner narrowing obligations inside narrow() must still match js_narrow_bool(...) exactly.
  for (const fn of [f1, f2]) {
    const program = emitProgram(fn);
    const narrowings = program.obligations.filter((o) => o.kind === 'narrowing');
    assert.equal(narrowings.length, 1);
    assert.match(sliceAt(program.text, narrowings[0]!.silverSpan), /^js_narrow_bool\(.*\)$/);
  }
});

// src-silver-p1-02: counters.indexSteps assertion must record a translation_check obligation.
test('src-silver-p1-02: indexSteps assertion records a translation_check obligation', LIMIT, async () => {
  const [fn] = await lowerControl(
    `export function f(a: bigint[], i: number): bigint {
      return a[i - 1]!;
    }`,
    [{ symbol: 'f', effects: ['r a.[]'] }],
  );
  const program = emitProgram(fn!);
  assert.equal(textProblem(program.text, fn!), undefined);
  const stepChecks = program.obligations.filter(
    (o) => o.kind === 'translation_check' && sliceAt(program.text, o.silverSpan).includes('js_ix_sub(v1_i, 1)'),
  );
  assert.equal(stepChecks.length, 1, program.text);
  assert.equal(sliceAt(program.text, stepChecks[0]!.silverSpan), 'js_ix_literal(1) && js_ix_sub(v1_i, 1)');
});

// src-silver-p1-03: helper blocks record their actual startByte/startUtf16 offset in semantics/*.vpr.
test('src-silver-p1-03: extracted helpers record their real offset in semantics/*.vpr', LIMIT, async () => {
  const [fn] = await lowerControl(
    `export function f(x: number, a: bigint[]): boolean {
      return Number.isNaN(Math.round(x)) && a[0]! > 0n;
    }`,
    [{ symbol: 'f', effects: ['r a.[]'] }],
  );
  const program = emitProgram(fn!);
  const helperNames = ['js_math_round', 'js_number_is_nan', 'js_math_trunc'];
  for (const name of helperNames) {
    const header = program.headers.find((h) => h.name === name);
    assert.ok(header, `expected helper ${name} in program`);
    // The block's origin sits on the blank line right after the helper's closing `}`.
    let originLine = header.line - 1;
    while (originLine < program.lines.length && !program.lines[originLine]) originLine++;
    const origin = program.lines[originLine];
    assert.ok(origin, `expected origin for helper ${name}`);
    const full = semanticsText(origin.span.file);
    assert.ok(origin.span.startUtf16 > 0, `${name} should not start at UTF-16 offset 0`);
    assert.ok(origin.span.startByte > 0, `${name} should not start at byte offset 0`);
    const utf16Slice = full.slice(origin.span.startUtf16, origin.span.endUtf16);
    const byteSlice = Buffer.from(full, 'utf8').subarray(origin.span.startByte, origin.span.endByte).toString('utf8');
    assert.equal(utf16Slice, byteSlice);
    assert.ok(utf16Slice.startsWith(`function ${name}(`), `unexpected slice for ${name}: ${utf16Slice.slice(0, 60)}`);
  }
});

// src-silver-p2-01: record[] parameter without element effects/reads still declares js_el_record and js_locs_record permissions.
test('src-silver-p2-01: record[] parameter without element effects declares js_el_record and js_locs_record permissions', LIMIT, async () => {
  const [fn] = await lowerControl(
    `export interface R { x: bigint }
    export function f(xs: R[]): number {
      return xs.length;
    }`,
    [{ symbol: 'f' }],
    EXT,
  );
  for (const [label, program] of [['emitProgram', emitProgram(fn!)], ['emitPrecondition', emitPrecondition(fn!)]] as const) {
    assert.equal(textProblem(program.text, fn!), undefined, label);
    assert.ok(program.text.includes('field js_el_record: Ref\n'), `${label}: missing field js_el_record`);
    assert.ok(program.text.includes('js_locs_record: Set[Ref]'), `${label}: missing js_locs_record parameter`);
    assert.ok(
      program.text.includes('requires forall l: Ref :: {l.js_el_record} l in js_locs_record ==> acc(l.js_el_record)'),
      `${label}: missing js_locs_record permission`,
    );
  }
});
