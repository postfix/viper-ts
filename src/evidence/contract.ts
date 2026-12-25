// targets/<n>/resolved-contract.json: the contract of a target as Viper-TS read it, each name resolved and each
// expression with its types (evidence design "Resolved contract"). This file loads nothing of `typescript`.
import { isDeepStrictEqual } from "node:util";
import type { Clause, Expression } from "../lower/ir.ts";
import { numberText } from "../values.ts";
import type { Claim, SourcePosition } from "./receipt.ts";

export interface ResolvedClause { id: string; span: SourcePosition; text: string; expression: string }

export interface ResolvedContract {
  schemaVersion: 1;
  target: { file: string; symbol: string };
  contractSha256: string;
  clauses: ResolvedClause[];
  loops: { id: string; loop: NonNullable<Claim["invariants"]>[number]["loop"]; clauses: ResolvedClause[] }[];
  inputDomain: Claim["inputDomain"];
  effects: (Claim["effects"][number] & { span: SourcePosition })[];
  features: string[];
  assumptions: Claim["assumptions"];
  callees: NonNullable<Claim["callees"]>;
}

// Fully bracketed. A leaf has its type, a number its 64 bits, and a read in the state at entry says so.
export function resolvedExpression(e: Expression): string {
  const of = resolvedExpression;
  switch (e.kind) {
    case "literal":
      return `${typeof e.value === "number" ? numberText(e.value) : e.value}:${e.type}`;
    case "variable": return `${e.variable.kind === "result" ? "result" : e.variable.name}:${e.type}`;
    case "unary": return `(${e.operator} ${of(e.operand)})`;
    case "binary": return `(${e.operator} ${of(e.left)} ${of(e.right)})`;
    case "conditional": return `(if ${of(e.condition)} ${of(e.whenTrue)} ${of(e.whenFalse)})`;
    case "field": return `${e.state === "entry" ? "entry:" : ""}${e.object.name}.${e.field}:${e.type}`;
    case "allocate":
    case "call": throw new TypeError(`a clause cannot have a ${e.kind}`);
  }
}

export const resolvedClause = ({ id, span, expression }: Clause, text: string): ResolvedClause =>
  ({ id, span, text, expression: resolvedExpression(expression) });

// What a resolved contract says must be what the claim of its target says, and each span a part of contracts.json.
export function contractProblem(
  resolved: ResolvedContract, target: ResolvedContract["target"], claim: Claim, contractSha256: string, contractsLength: number,
): string | null {
  const texts = (clauses: { id: string; text: string }[]) => clauses.map(({ id, text }) => ({ id, text }));
  const invariants = claim.invariants ?? [];
  const same: [string, unknown, unknown][] = [
    ["target", resolved.target, target],
    ["contractSha256", resolved.contractSha256, contractSha256],
    ["clauses", texts(resolved.clauses), [...claim.preconditions, ...claim.postconditions]],
    ["loops", resolved.loops.map(({ id, loop, clauses }) => ({ id, loop, clauses: texts(clauses) })),
      invariants.map(({ id, loop, clauses }) => ({ id, loop, clauses }))],
    ["inputDomain", resolved.inputDomain, claim.inputDomain],
    ["effects", resolved.effects.map(({ span: _, ...effect }) => effect), claim.effects],
    ["features", resolved.features, claim.features],
    ["assumptions", resolved.assumptions, claim.assumptions],
    ["callees", resolved.callees, claim.callees ?? []],
  ];
  const other = same.find(([, said, claimed]) => !isDeepStrictEqual(said, claimed));
  if (other) return `the ${other[0]} are not those of the claim`;
  const spans = [...resolved.clauses, ...resolved.loops.flatMap(({ clauses }) => clauses), ...resolved.effects];
  return spans.every(({ span }) => span.file === "contracts.json" && span.startByte <= span.endByte && span.endByte <= contractsLength)
    ? null : "a span is not a part of contracts.json";
}
