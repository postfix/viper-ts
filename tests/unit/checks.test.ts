// The obligations for contract checks and for completeness of the closure (evidence design "New obligations",
// R-VIP-02).
import assert from "node:assert/strict";
import { test } from "node:test";
import { emitProgram } from "../../src/silver/emit.ts";
import { judgeProof } from "../../src/silver/obligations.ts";
import { EXAMPLES, SOURCE } from "./fixtures/examples.ts";
import { lower } from "./fixtures/lowered.ts";

const LIMIT = { timeout: 600_000 };
const at = (text: string, { startLine, startColumn, endColumn }: { startLine: number; startColumn: number; endColumn: number }) =>
  text.split("\n")[startLine - 1]!.slice(startColumn - 1, endColumn - 1);

test("a program has one obligation for each clause, for the admission and for each member with a body", LIMIT, async () => {
  const [fn] = await lower(SOURCE, EXAMPLES.filter(({ symbol }) => symbol === "guarded"));
  const program = emitProgram(fn!);
  assert.deepEqual(program.added.map((o) => `${o.id} ${o.clauseId ?? "-"} ${at(program.text, o.silverSpan).split("(")[0]}`), [
    "well_formed:0 requires[0] ",
    "well_formed:1 ensures[0] ",
    "well_formed:2 ensures[1] ",
    "precondition_admission:0 - method m_guarded",
    "closure_member:0 - function js_bigint_div",
    "closure_member:1 - method m_guarded",
  ]);
  assert.deepEqual(program.obligations.filter(({ kind }) => program.added.some((o) => o.kind === kind)), []);
});

test("not.wellformed inside a clause rejects its well_formed obligation and nothing else", LIMIT, async () => {
  const [fn] = await lower(SOURCE, EXAMPLES.filter(({ symbol }) => symbol === "guarded"));
  const program = emitProgram(fn!);
  const all = [...program.obligations, ...program.added];
  const clause = program.added.find((o) => o.clauseId === "ensures[0]")!.silverSpan;
  const error = (kind: string, startColumn: number) => ({
    kind, reason: "division.by.zero", member: "m_guarded", message: "",
    start: { line: clause.startLine, column: startColumn }, end: { line: clause.endLine, column: clause.endColumn },
  });
  const judged = (errors: ReturnType<typeof error>[]) =>
    judgeProof(all, { outcome: "verification_failure", result: { errors } as never });
  const inside = judged([error("not.wellformed", clause.startColumn + 1)]);
  assert.deepEqual(inside.unmatched, []);
  assert.deepEqual(inside.obligations.filter(({ state }) => state === "REJECTED").map(({ id }) => id), ["well_formed:1"]);
  // Outside the clause, and another error inside it.
  assert.equal(judged([error("not.wellformed", clause.startColumn - 1)]).unmatched.length, 1);
  assert.equal(judged([error("assert.failed", clause.startColumn + 1)]).unmatched.length, 1);
  assert.ok(judgeProof(all, { outcome: "success", result: {} as never }).obligations
    .filter(({ kind }) => kind === "well_formed").every(({ state }) => state === "PROVED"));
});
