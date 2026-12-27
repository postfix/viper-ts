// targets/<n>/resolved-contract.json: the contract of a target as Viper-TS read it, each name resolved and each
// expression with its types (evidence design "Resolved contract"). This file loads nothing of `typescript`.
import { isDeepStrictEqual } from "node:util";
import type { Clause, Expression, Variable } from "../lower/ir.ts";
import { numberText, stringText } from "../values.ts";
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

// Fully bracketed. A leaf has its type, a number its 64 bits, and a read in the state at entry says so. A
// parameter in `assigned`, by its index, has two values: `entry:` marks the one at entry, which `old` reads, and
// which its name means in `requires` and `ensures`. In an invariant its name is the present value.
// A local has its index, as two loops can each declare one of the same name.
export function resolvedExpression(e: Expression, assigned: ReadonlySet<number> = new Set()): string {
  const of = (part: Expression) => resolvedExpression(part, assigned);
  const named = ({ kind, name, index }: Variable) => {
    if (kind === "local") return `${name}#${index}`;
    // No parameter or local that the clause can see has its name.
    if (kind === "bound") return `${name}@${index}`;
    return kind === "result" ? "result" : kind === "parameter" && assigned.has(index) ? `entry:${name}` : name;
  };
  switch (e.kind) {
    case "literal":
      return `${typeof e.value === "number" ? numberText(e.value) : typeof e.value === "string" ? stringText(e.value) : e.value}:${e.type}`;
    // A value of the base type where a tagged one is wanted, a tagged one used as its base type, and a length.
    case "wrap":
    case "narrow": return `(${e.kind} ${of(e.operand)}):${e.type}`;
    case "length": return `(length ${of(e.operand)})`;
    case "array-length": return `(array-length ${of(e.operand)})`;
    case "element": return `(element ${of(e.array)} ${of(e.index)}):${e.type}`;
    case "variable": return `${named(e.variable)}:${e.type}`;
    case "unary": return `(${e.operator} ${of(e.operand)})`;
    case "quantifier": return `(${e.quantifier} ${e.ranges.map(({ variable, start, end }) =>
      `(${named(variable)} ${of(start)} ${of(end)})`).join(" ")} ${of(e.body)})`;
    case "binary": return `(${e.operator} ${of(e.left)} ${of(e.right)})`;
    case "conditional": return `(if ${of(e.condition)} ${of(e.whenTrue)} ${of(e.whenFalse)})`;
    // The object is named as anywhere else, in brackets: its name alone can stand for two.
    case "element-field": return `${e.state === "entry" ? "entry:" : ""}(${of(e.object)}).${e.field}:${e.type}`;
    case "field": return `${e.state === "entry" ? "entry:" : ""}(${named(e.object)}).${e.field}:${e.type}`;
    case "allocate":
    case "array-literal":
    case "call": throw new TypeError(`a clause cannot have a ${e.kind}`);
  }
}

export const resolvedClause = ({ id, span, expression }: Clause, text: string, assigned: ReadonlySet<number>): ResolvedClause =>
  ({ id, span, text, expression: resolvedExpression(expression, assigned) });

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
