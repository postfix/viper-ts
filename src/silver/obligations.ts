// What must be proved, and which runner error rejects which part (design "Obligations" and
// "Matching errors to obligations").
import type { RunnerError, RunnerRun } from '../backend/runner.ts';
import { GAVE_UP_NOTE, type Obligation, type SourcePosition, type ViperPosition } from '../evidence/receipt.ts';

export interface Site {
  kind: Obligation['kind'];
  clauseId?: string;
  /** Of a `call_` kind. */
  callee?: Obligation['callee'];
  sourceSpan: SourcePosition;
  silverSpan: ViperPosition;
}

// An obligation as the emitter and the judgement of a run know it, without what only the receipt says.
export type Listed = Site & Pick<Obligation, 'id' | 'state' | 'diagnostic'>;
export interface QuantifiedPermissionSite {
  id: string;
  kind: 'invariant_entry' | 'invariant_kept' | 'call_requires';
  silverSpan: ViperPosition;
}

// The one error, and its reason, that rejects a kind of obligation. A division, a power and the transfer of a call
// take any reason.
const ERRORS: Record<Obligation['kind'], { error: string; reason?: string }> = {
  postcondition: { error: 'postcondition.violated', reason: 'assertion.false' },
  frame: { error: 'postcondition.violated', reason: 'assertion.false' },
  permission_return: { error: 'postcondition.violated', reason: 'insufficient.permission' },
  read_effect: { error: 'assert.failed', reason: 'assertion.false' },
  write_effect: { error: 'assert.failed', reason: 'assertion.false' },
  source_division: { error: 'application.precondition' },
  contract_division: { error: 'application.precondition' },
  source_exponent: { error: 'application.precondition' },
  contract_exponent: { error: 'application.precondition' },
  narrowing: { error: 'application.precondition' },
  index_bounds: { error: 'assert.failed', reason: 'assertion.false' },
  record_escape: { error: 'assert.failed', reason: 'assertion.false' },
  // The function that reads an element of a clause needs the index to be inside the array.
  contract_index: { error: 'application.precondition' },
  contract_read_effect: { error: 'application.precondition' },
  // A number variable beside a quantifier needs to be a key: whole, from 0 to 4294967295.
  contract_range: { error: 'application.precondition' },
  invariant_entry: { error: 'invariant.not.established', reason: 'assertion.false' },
  invariant_kept: { error: 'invariant.not.preserved', reason: 'assertion.false' },
  loop_permission_entry: { error: 'invariant.not.established', reason: 'insufficient.permission' },
  loop_permission_kept: { error: 'invariant.not.preserved', reason: 'insufficient.permission' },
  loop_frame_entry: { error: 'invariant.not.established', reason: 'assertion.false' },
  loop_frame_kept: { error: 'invariant.not.preserved', reason: 'assertion.false' },
  // That a counter has a key or is below 0, at the start of a loop and after each round.
  loop_index_entry: { error: 'invariant.not.established', reason: 'assertion.false' },
  loop_index_kept: { error: 'invariant.not.preserved', reason: 'assertion.false' },
  call_effect: { error: 'assert.failed', reason: 'assertion.false' },
  call_requires: { error: 'assert.failed', reason: 'assertion.false' },
  // The checks in front of the call come first, so this error has no expected cause.
  call_transfer: { error: 'call.precondition' },
  // The domain of a literal union: at the end, at a loop, or an assertion immediately after allocation.
  declared_type: { error: 'postcondition.violated', reason: 'assertion.false' },
  declared_type_entry: { error: 'invariant.not.established', reason: 'assertion.false' },
  declared_type_kept: { error: 'invariant.not.preserved', reason: 'assertion.false' },
  // The lines of elements that no effect and no clause has (M6 design "Loops"): the frame of the method over the
  // given locations, the returned permissions of a type without an element effect, and each `assert` of a fact that
  // cannot fail in a correct program, at any position inside it.
  element_frame: { error: 'postcondition.violated', reason: 'assertion.false' },
  element_return: { error: 'postcondition.violated', reason: 'insufficient.permission' },
  record_frame: { error: 'postcondition.violated', reason: 'assertion.false' },
  record_return: { error: 'postcondition.violated', reason: 'insufficient.permission' },
  translation_check: { error: 'assert.failed', reason: 'assertion.false' },
  // Any reason, anywhere inside the clause.
  well_formed: { error: 'not.wellformed' },
  // These are judged by what the run knows, not by an error (see decision.ts).
  precondition_admission: { error: '' },
  closure_member: { error: '' },
  closure_callee: { error: '' },
};
// The order of the list.
export const ORDER = Object.keys(ERRORS) as Obligation['kind'][];

/** The list of a program, all NOT_RUN: by kind, then by start, the outer expression first. */
export function listObligations(sites: Site[]): Listed[] {
  const sorted = [...sites].sort(({ kind: a, silverSpan: x }, { kind: b, silverSpan: y }) =>
    ORDER.indexOf(a) - ORDER.indexOf(b) || x.startLine - y.startLine || x.startColumn - y.startColumn ||
    y.endLine - x.endLine || y.endColumn - x.endColumn);
  const counts = new Map<Obligation['kind'], number>();
  return sorted.map((site) => {
    const n = counts.get(site.kind) ?? 0;
    counts.set(site.kind, n + 1);
    return { id: `${site.kind}:${n}`, ...site, state: 'NOT_RUN' };
  });
}

const rejects = ({ kind, reason }: RunnerError, of: Obligation['kind']) =>
  (kind === ERRORS[of].error || (of === 'declared_type' && kind === 'assert.failed')) &&
  (ERRORS[of].reason === undefined || reason === ERRORS[of].reason);

const QUANTIFIED_PERMISSION_ERRORS: Record<QuantifiedPermissionSite['kind'], string> = {
  invariant_entry: 'invariant.not.established',
  invariant_kept: 'invariant.not.preserved',
  call_requires: 'assert.failed',
};

function atPosition({ start, end }: RunnerError, span: ViperPosition): boolean {
  return start?.line === span.startLine && start.column === span.startColumn &&
    end?.line === span.endLine && end.column === span.endColumn;
}

function inside({ start, end }: RunnerError, span: ViperPosition): boolean {
  const before = (line: number, column: number, other: number, at: number) => line < other || (line === other && column <= at);
  return !!start && !!end && before(span.startLine, span.startColumn, start.line, start.column) &&
    before(end.line, end.column, span.endLine, span.endColumn);
}

// The reasons with which Z3 says that it stopped looking: it has no method for the arithmetic, or it used up
// its resources. It gives them for true and for false claims. "(incomplete quantifiers)" is not one of them,
// as plainly false claims get it too.
export const GIVE_UPS = new Set(['(incomplete (theory arithmetic))', 'canceled']);
/**
 * The obligations after the main proof ran. An error in `unmatched` cannot be assigned, which makes
 * the target's result inconsistent.
 */
export function judgeProof<T extends Listed>(
  obligations: T[], run: Pick<RunnerRun, 'outcome' | 'result'>,
  quantifiedPermissionSites: readonly QuantifiedPermissionSite[] = [],
):
  { obligations: T[]; unmatched: RunnerError[] } {
  const { outcome, result } = run;
  const failed = outcome === 'verification_failure' && result ? result.errors : [];
  // The kinds and reasons of the errors at each failed obligation. No message text, which can differ between runs.
  const rejected = new Map<T, Set<string>>();
  // Those with a failed check that Z3 did not give up on.
  const refuted = new Set<T>();
  const quantifiedPermission = (error: RunnerError, obligation: T) => error.reason === 'insufficient.permission' &&
    quantifiedPermissionSites.some(({ id, kind, silverSpan }) => id === obligation.id && kind === obligation.kind &&
      error.kind === QUANTIFIED_PERMISSION_ERRORS[kind] && atPosition(error, silverSpan) &&
      (kind === 'call_requires' || !obligations.some((wellFormed) => wellFormed.kind === 'well_formed' &&
        wellFormed.clauseId === obligation.clauseId && inside(error, wellFormed.silverSpan) &&
        failed.some((other) => other.kind === 'not.wellformed' && other.reason === 'insufficient.permission' &&
          inside(other, wellFormed.silverSpan)))));
  const quantifiedPermissionOfWellFormed = (error: RunnerError, obligation: T) => obligation.kind === 'well_formed' &&
    error.reason === 'insufficient.permission' && quantifiedPermissionSites.some(({ id, kind, silverSpan }) =>
      (kind === 'invariant_entry' || kind === 'invariant_kept') &&
      obligations.some((invariant) => invariant.id === id && invariant.kind === kind &&
        invariant.clauseId === obligation.clauseId) && error.kind === QUANTIFIED_PERMISSION_ERRORS[kind] &&
      atPosition(error, silverSpan) && inside(error, obligation.silverSpan) &&
      failed.some((other) => other.kind === 'not.wellformed' && other.reason === 'insufficient.permission' &&
        inside(other, obligation.silverSpan)));
  const unmatched = failed.filter((error) => {
    // A clause of a callee that reads an element is checked at a call by the function that reads it, whose
    // precondition fails inside the assertion.
    const found = obligations.filter((o) => o.kind === 'call_requires' && error.kind === 'application.precondition'
      ? error.reason === 'assertion.false' && inside(error, o.silverSpan)
      // Silicon reports a failed conjunction at the part that fails.
      : (rejects(error, o.kind) || quantifiedPermission(error, o) || quantifiedPermissionOfWellFormed(error, o)) &&
        (o.kind === 'well_formed' || o.kind === 'translation_check' ? inside(error, o.silverSpan) : atPosition(error, o.silverSpan)));
    for (const obligation of found) {
      rejected.set(obligation, (rejected.get(obligation) ?? new Set()).add(`${error.kind} (${error.reason})`));
      if (!GIVE_UPS.has(error.reasonUnknown!)) refuted.add(obligation);
    }
    return found.length === 0;
  });
  const unknown = outcome === 'verification_failure'
    ? 'Silicon gave no verdict on it: the proof failed at another place'
    : `Silicon gave no verdict on it: the run ended with ${outcome}`;
  const judged = (o: T): T => {
    if (outcome === 'success' && result) return { ...o, state: 'PROVED' };
    const errors = rejected.get(o);
    if (!errors) return { ...o, state: 'UNKNOWN', diagnostic: unknown };
    const found = `Silicon: ${[...errors].sort().join('; ')}`;
    return refuted.has(o) ? { ...o, state: 'REJECTED', diagnostic: found }
      : { ...o, state: 'UNKNOWN', gaveUp: true, diagnostic: `${found}${GAVE_UP_NOTE}` };
  };
  return { obligations: obligations.map(judged), unmatched };
}

/** The errors of the precondition program that do not only mean "not shown to be impossible". */
export function preconditionErrors(
  errors: RunnerError[], clauses: readonly { member: string; silverSpan: ViperPosition }[] = [],
): RunnerError[] {
  return errors.filter((error) => error.kind !== 'assert.failed' && error.kind !== 'application.precondition' && !(
    error.kind === 'not.wellformed' && error.reason === 'insufficient.permission' && clauses.some(({ member, silverSpan }) =>
      error.member === member && inside(error, silverSpan))
  ));
}
