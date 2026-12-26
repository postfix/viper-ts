// The kinds of obligation and the one error that rejects each (M3 design "Obligations").
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RunnerError } from '../../src/backend/runner.ts';
import { judgeProof, listObligations, type Listed, type QuantifiedPermissionSite, type Site } from '../../src/silver/obligations.ts';

const span = { file: 'a.ts', startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const site = (kind: Site['kind'], line: number): Site =>
  ({ kind, sourceSpan: span, silverSpan: { startLine: line, startColumn: 3, endLine: line, endColumn: 9 } });

const error = (kind: string, reason: string, line: number, column = 3): RunnerError =>
  ({ kind, reason, member: null, message: kind, start: { line, column }, end: { line, column: 9 } });

const EXPECTED: [Site['kind'], string, string][] = [
  ['postcondition', 'postcondition.violated', 'assertion.false'],
  ['frame', 'postcondition.violated', 'assertion.false'],
  ['permission_return', 'postcondition.violated', 'insufficient.permission'],
  ['read_effect', 'assert.failed', 'assertion.false'],
  ['write_effect', 'assert.failed', 'assertion.false'],
  ['source_division', 'application.precondition', 'assertion.false'],
  ['contract_division', 'application.precondition', 'assertion.false'],
  ['contract_range', 'application.precondition', 'assertion.false'],
  ['invariant_entry', 'invariant.not.established', 'assertion.false'],
  ['invariant_kept', 'invariant.not.preserved', 'assertion.false'],
  ['loop_permission_entry', 'invariant.not.established', 'insufficient.permission'],
  ['loop_permission_kept', 'invariant.not.preserved', 'insufficient.permission'],
  ['loop_frame_entry', 'invariant.not.established', 'assertion.false'],
  ['loop_frame_kept', 'invariant.not.preserved', 'assertion.false'],
  ['call_effect', 'assert.failed', 'assertion.false'],
  ['call_requires', 'assert.failed', 'assertion.false'],
  ['call_transfer', 'call.precondition', 'assertion.false'],
];
const KINDS = EXPECTED.map(([kind]) => kind);
// Errors that only a fault of Viper-TS can cause.
const NEVER = ['not.wellformed', 'assignment.failed', 'exhale.failed'];
// These take every reason of their error (M4 design "Obligations" for call_transfer).
const ANY_REASON = (kind: string) => kind.endsWith('_division') || kind === 'contract_range' || kind === 'call_transfer';

test('the kinds are listed in their order, and by position within one kind', () => {
  const sites = [...KINDS].reverse().flatMap((kind, i) => [site(kind, 2 * i + 2), site(kind, 2 * i + 1)]);
  const listed = listObligations(sites);
  assert.deepEqual(listed.map((o) => o.id), KINDS.flatMap((kind) => [`${kind}:0`, `${kind}:1`]));
  for (let i = 0; i < listed.length; i += 2) assert.ok(listed[i]!.silverSpan.startLine < listed[i + 1]!.silverSpan.startLine);
});

const judge = (
  obligations: Listed[], found: RunnerError,
  quantifiedPermissionSites?: QuantifiedPermissionSite[],
) => judgeProof(obligations, { outcome: 'verification_failure', result: { errors: [found] } as never }, quantifiedPermissionSites);

test('each kind is rejected only by its own error and reason, at its position', () => {
  for (const [kind, errorKind, reason] of EXPECTED) {
    const obligations = listObligations([site(kind, 1)]);
    const own = judge(obligations, error(errorKind, reason, 1));
    assert.deepEqual([own.obligations[0]!.state, own.unmatched.length], ['REJECTED', 0], kind);
    const others = [
      error(errorKind, reason, 2),
      error(errorKind, reason, 1, 4),
      ...NEVER.map((other) => error(other, reason, 1)),
      ...[...new Set(EXPECTED.map(([, expected]) => expected))].filter((other) => other !== errorKind)
        // A read inside an assertion of a callee's clause fails with the error of the function that reads.
        .filter((other) => !(kind === 'call_requires' && other === 'application.precondition'))
        .map((other) => error(other, reason, 1)),
      // The two division kinds take any reason, as in M1.
      ...(ANY_REASON(kind) ? [] : ['assertion.false', 'insufficient.permission', 'division.by.zero']
        .filter((other) => other !== reason).map((other) => error(errorKind, other, 1))),
    ];
    for (const other of others) {
      const found = judge(obligations, other);
      assert.deepEqual([found.obligations[0]!.state, found.unmatched], ['UNKNOWN', [other]], `${kind}: ${other.kind} ${other.reason}`);
    }
  }
});

test('a failed read inside the assertion of a call belongs to its call_requires', () => {
  const obligations = listObligations([site('call_requires', 1)]);
  const state = (reason: string) => judge(obligations, error('application.precondition', reason, 1)).obligations[0]!.state;
  assert.deepEqual([state('assertion.false'), state('insufficient.permission')], ['REJECTED', 'UNKNOWN']);
});

test('quantifier permission errors keep their invariant, call, and well-definedness classifications', () => {
  const cases: [('invariant_entry' | 'invariant_kept' | 'call_requires'), string][] = [
    ['invariant_entry', 'invariant.not.established'],
    ['invariant_kept', 'invariant.not.preserved'],
    ['call_requires', 'assert.failed'],
  ];
  for (const [kind, errorKind] of cases) {
    const obligations = listObligations([site(kind, 1)]);
    const quantified = { id: obligations[0]!.id, kind, silverSpan: obligations[0]!.silverSpan };
    const accepted = judge(obligations, error(errorKind, 'insufficient.permission', 1), [quantified]);
    assert.deepEqual([accepted.obligations[0]!.state, accepted.unmatched.length], ['REJECTED', 0], kind);
    for (const wrong of [
      error(errorKind, 'division.by.zero', 1), error(errorKind, 'insufficient.permission', 2),
      error('assignment.failed', 'insufficient.permission', 1),
    ]) {
      const rejected = judge(obligations, wrong);
      assert.deepEqual([rejected.obligations[0]!.state, rejected.unmatched], ['UNKNOWN', [wrong]], kind);
    }
    const unmarked = judge(obligations, error(errorKind, 'insufficient.permission', 1));
    assert.deepEqual([unmarked.obligations[0]!.state, unmarked.unmatched.length], ['UNKNOWN', 1], `${kind}: plain clause`);
  }

  const invariantSites = listObligations([site('invariant_entry', 1), site('well_formed', 1)]);
  const invariantSite = invariantSites.find(({ kind }) => kind === 'invariant_entry')!;
  const invariantPermission = error('invariant.not.established', 'insufficient.permission', 1);
  const invariantWellFormedness = error('not.wellformed', 'insufficient.permission', 1);
  const paired = judgeProof(invariantSites, {
    outcome: 'verification_failure', result: { errors: [invariantPermission, invariantWellFormedness] } as never,
  }, [{ id: invariantSite.id, kind: 'invariant_entry', silverSpan: invariantSite.silverSpan }]);
  assert.deepEqual([paired.obligations.map(({ kind, state }) => [kind, state]), paired.unmatched],
    [[['invariant_entry', 'REJECTED'], ['well_formed', 'REJECTED']], []]);
  const wellDefined = judge(listObligations([site('well_formed', 1)]), error('not.wellformed', 'insufficient.permission', 1));
  assert.deepEqual([wellDefined.obligations[0]!.state, wellDefined.unmatched.length], ['REJECTED', 0]);
  const elsewhere = error('not.wellformed', 'insufficient.permission', 2);
  assert.deepEqual(judge(listObligations([site('well_formed', 1)]), elsewhere).unmatched, [elsewhere]);
});

test('a frame and a returned permission at one position are told apart by the reason', () => {
  const obligations = listObligations([site('frame', 1), site('permission_return', 1)]);
  const states = (found: RunnerError) => judge(obligations, found).obligations.map((o) => `${o.kind} ${o.state}`);
  assert.deepEqual(states(error('postcondition.violated', 'insufficient.permission', 1)),
    ['frame UNKNOWN', 'permission_return REJECTED']);
  assert.deepEqual(states(error('postcondition.violated', 'assertion.false', 1)),
    ['frame REJECTED', 'permission_return UNKNOWN']);
});
