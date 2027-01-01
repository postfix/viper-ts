// What keeps a PROVED target from being a plain one: a proof that holds also for a wrong function, or says
// nothing of a call that does not return. The probes are a second Viper program, run only after a proof.
import type { RunnerRun } from "./backend/runner.ts";
import { unusable } from "./decision.ts";
import type { Caveat, ClauseAnswer, ClauseWitness, SourcePosition } from "./evidence/receipt.ts";
import type { FunctionIr } from "./lower/ir.ts";
import { clauseProbe, NEVER_PROBE } from "./silver/emit.ts";
import { GIVE_UPS } from "./silver/obligations.ts";

export interface Probes {
  // The IDs of the clauses of ensures that are probed, which have no witness, and whether `false` is.
  clauses: string[];
  never: boolean;
}

// What one probe showed of its postcondition. "holds": the proof succeeded, which is the bad answer.
type Answer = "holds" | "fails" | "unknown";

// `run` is undefined where no probe program ran: then every probe is without an answer.
function answer(run: RunnerRun | undefined, members: string[], member: string): Answer {
  if (!run || unusable({ run, members }) !== null || !run.result) return "unknown";
  const errors = run.result.errors.filter((error) => error.member === member || error.member === null);
  if (errors.length === 0) return "holds";
  // Only a postcondition that Silicon looked at and refused counts: another error can end the check before it.
  const refused = errors.some(({ kind, member: at, reasonUnknown }) =>
    at === member && kind === "postcondition.violated" && !GIVE_UPS.has(reasonUnknown!));
  return refused ? "fails" : "unknown";
}

// The mark of the loops of a function and of its callees: nothing shows that any of them ends.
export function loopCaveats(
  loops: readonly SourcePosition[], callees: readonly (readonly Caveat[])[], callSpans: readonly SourcePosition[],
): Caveat[] {
  const inherited = (code: Caveat["code"]) => callees.flatMap((caveats, callee): Caveat[] =>
    (caveats.some((one) => one.code === code) ? [{ code, callee, span: callSpans[callee]! }] : []));
  return [
    ...loops.map((span): Caveat => ({ code: "MAY_NOT_END", span })),
    ...(["MAY_NOT_END", "PROVES_FALSE", "PROVES_FALSE_UNCHECKED"] as const).flatMap(inherited),
  ];
}

/** What is said of each clause of ensures: a witness shows that it says something, a proved probe that it does not. */
export function clauseAnswers(fn: FunctionIr, witnesses: readonly (ClauseWitness | undefined)[], caveats: readonly Caveat[]): ClauseAnswer[] {
  return fn.ensures.map(({ id }, i): ClauseAnswer => {
    const witness = witnesses[i];
    if (witness) return { clauseId: id, answer: "meaningful", witness };
    return { clauseId: id, answer: caveats.some((one) => one.clauseId === id && one.code === "CLAUSE_ALWAYS_TRUE") ? "empty" : "unknown" };
  });
}

export function probeCaveats(
  fn: FunctionIr, probes: Probes, run: RunnerRun | undefined, members: string[],
): Caveat[] {
  const found: Caveat[] = [];
  if (probes.never) {
    const never = answer(run, members, NEVER_PROBE);
    if (never !== "fails") found.push({ code: never === "holds" ? "PROVES_FALSE" : "PROVES_FALSE_UNCHECKED", span: fn.span });
  }
  for (const { id, span } of fn.ensures.filter((clause) => probes.clauses.includes(clause.id))) {
    // A refused probe does not say that the clause can be false: Silicon can have failed to show what holds.
    found.push({ code: answer(run, members, clauseProbe(id)) === "holds" ? "CLAUSE_ALWAYS_TRUE" : "CLAUSE_UNCHECKED", clauseId: id, span });
  }
  return found;
}
