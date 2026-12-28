// What keeps a PROVED target from being a plain one: a proof that holds also for a wrong function, or says
// nothing of a call that does not return. The probes are a second Viper program, run only after a proof.
import type { RunnerRun } from "./backend/runner.ts";
import { unusable } from "./decision.ts";
import type { Caveat, SourcePosition } from "./evidence/receipt.ts";
import type { FunctionIr } from "./lower/ir.ts";
import { clauseProbe, NEVER_PROBE } from "./silver/emit.ts";
import { GIVE_UPS } from "./silver/obligations.ts";

export interface Probes {
  // The clauses of ensures that are probed, and whether `false` is.
  clauses: number;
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

export function probeCaveats(
  fn: FunctionIr, probes: Probes, run: RunnerRun | undefined, members: string[],
): Caveat[] {
  const found: Caveat[] = [];
  if (probes.never) {
    const never = answer(run, members, NEVER_PROBE);
    if (never !== "fails") found.push({ code: never === "holds" ? "PROVES_FALSE" : "PROVES_FALSE_UNCHECKED", span: fn.span });
  }
  for (const { id, span } of fn.ensures.slice(0, probes.clauses)) {
    const always = answer(run, members, clauseProbe(id));
    if (always !== "fails") found.push({ code: always === "holds" ? "CLAUSE_ALWAYS_TRUE" : "CLAUSE_UNCHECKED", clauseId: id, span });
  }
  return found;
}
