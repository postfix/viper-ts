// What must be proved, and which runner error rejects which part (design "Obligations" and
// "Matching errors to obligations").
import type { RunnerError, RunnerRun } from '../backend/runner.ts';
import type { Obligation, SourcePosition, ViperPosition } from '../evidence/receipt.ts';

export interface Site {
  kind: Obligation['kind'];
  clauseId?: string;
  sourceSpan: SourcePosition;
  viperSpan: ViperPosition;
}

const KINDS: Obligation['kind'][] = ['postcondition', 'source_division', 'contract_division'];

/** The list of a program, all NOT_RUN: by kind, then by start, the outer expression first. */
export function listObligations(sites: Site[]): Obligation[] {
  const sorted = [...sites].sort(({ kind: a, viperSpan: x }, { kind: b, viperSpan: y }) =>
    KINDS.indexOf(a) - KINDS.indexOf(b) || x.startLine - y.startLine || x.startColumn - y.startColumn ||
    y.endLine - x.endLine || y.endColumn - x.endColumn);
  const counts = new Map<Obligation['kind'], number>();
  return sorted.map((site) => {
    const n = counts.get(site.kind) ?? 0;
    counts.set(site.kind, n + 1);
    return { id: `${site.kind}:${n}`, ...site, state: 'NOT_RUN' };
  });
}

// The kinds of error that reject a kind of obligation.
const rejects = (error: string, kind: Obligation['kind']) =>
  error === (kind === 'postcondition' ? 'postcondition.violated' : 'application.precondition');

function atPosition({ start, end }: RunnerError, span: ViperPosition): boolean {
  return start?.line === span.startLine && start.column === span.startColumn &&
    end?.line === span.endLine && end.column === span.endColumn;
}

/**
 * The obligations after the main proof ran. An error in `unmatched` cannot be assigned, which makes
 * the target's result inconsistent.
 */
export function judgeProof(obligations: Obligation[], run: Pick<RunnerRun, 'outcome' | 'result'>):
  { obligations: Obligation[]; unmatched: RunnerError[] } {
  const { outcome, result } = run;
  const failed = outcome === 'verification_failure' && result ? result.errors : [];
  const rejected = new Set<Obligation>();
  const unmatched = failed.filter((error) => {
    const found = obligations.filter((o) => rejects(error.kind, o.kind) && atPosition(error, o.viperSpan));
    for (const obligation of found) rejected.add(obligation);
    return found.length === 0;
  });
  const state = (o: Obligation): Obligation['state'] =>
    outcome === 'success' && result ? 'PROVED' : rejected.has(o) ? 'REJECTED' : 'UNKNOWN';
  return { obligations: obligations.map((o) => ({ ...o, state: state(o) })), unmatched };
}

/** The errors of the precondition program that do not only mean "not shown to be impossible". */
export function preconditionErrors(errors: RunnerError[]): RunnerError[] {
  return errors.filter(({ kind }) => kind !== 'assert.failed' && kind !== 'application.precondition');
}
