// Which loops are shown to end. Only one form counts: the condition compares a counter with a bound, the loop's
// only write to the counter is one step of 1 toward it, and the bound holds still. A `number` counts only as an
// integer within 2^53 - 1: beyond it, or at Infinity or NaN, a step changes nothing.
import type { SourcePosition } from "./evidence/receipt.ts";
import type { Expression, FunctionIr, Statement, Variable } from "./lower/ir.ts";

type Loop = Extract<Statement, { kind: "loop" }>;
type Assign = Extract<Statement, { kind: "assign" }>;

// What is added to or taken from a `.length`, which is at most 2^32.
const MAX_OFFSET = 1000;

const listsOf = (statement: Statement): Statement[][] => (statement.kind === "if" ? [statement.thenBody, statement.elseBody]
  : statement.kind === "loop" ? [statement.test, statement.body, statement.update] : []);

const assignments = (statements: readonly Statement[]): Assign[] => statements.flatMap((statement) =>
  [...(statement.kind === "assign" ? [statement] : []), ...listsOf(statement).flatMap(assignments)]);

const writes = (statements: readonly Statement[], variable: Variable) =>
  assignments(statements).filter((one) => one.variable === variable);

// A literal, also with a minus before it.
function literal(e: Expression): bigint | number | undefined {
  if (e.kind === "literal") return typeof e.value === "bigint" || typeof e.value === "number" ? e.value : undefined;
  if (e.kind !== "unary" || e.operator !== "-") return undefined;
  const value = literal(e.operand);
  return value === undefined ? undefined : -value;
}

const isOne = (e: Expression) => literal(e) === 1 || literal(e) === 1n;
const isVariable = (e: Expression, variable: Variable) => e.kind === "variable" && e.variable === variable;

// Whether the variable has one value while the loop runs: nothing assigns it, or one statement outside the loop.
function holds(fn: FunctionIr, loop: Loop, variable: Variable): boolean {
  if (variable.kind === "parameter") return true;
  return variable.kind === "local" && writes(fn.body, variable).length === 1 && writes([loop], variable).length === 0;
}

// The `.length` of an array or string that holds still, also with a literal of at most 1000 added or taken.
function isLength(fn: FunctionIr, loop: Loop, e: Expression): boolean {
  if (e.kind === "array-length" || e.kind === "length") {
    return e.operand.kind === "variable" && holds(fn, loop, e.operand.variable);
  }
  if (e.kind !== "binary" || (e.operator !== "+" && e.operator !== "-")) return false;
  const near = (offset: Expression) => {
    const value = literal(offset);
    return typeof value === "number" && Number.isInteger(value) && Math.abs(value) <= MAX_OFFSET;
  };
  return (isLength(fn, loop, e.left) && e.left.kind !== "binary" && near(e.right)) ||
    (e.operator === "+" && near(e.left) && e.right.kind !== "binary" && isLength(fn, loop, e.right));
}

// An integer that a step of 1 moves past: a safe literal, or a length.
function isSafe(fn: FunctionIr, loop: Loop, e: Expression): boolean {
  const value = literal(e);
  return value === undefined ? isLength(fn, loop, e) : Number.isSafeInteger(value);
}

// Whether the counter is a safe integer when the loop is entered: the last write before the loop, which stands in
// no other loop than this counter's, says so. `path` has, from the function's body to the loop, each list and the
// place in it.
function entersSafe(fn: FunctionIr, loop: Loop, counter: Variable, path: readonly { list: Statement[]; at: number }[]): boolean {
  for (let level = path.length - 1; level >= 0; level--) {
    const { list, at } = path[level]!;
    for (let i = at - 1; i >= 0; i--) {
      const statement = list[i]!;
      if (writes([statement], counter).length === 0) continue;
      return statement.kind === "assign" && isSafe(fn, loop, statement.value);
    }
    // Before an enclosing loop comes its own last round.
    const outer = level > 0 ? path[level - 1]!.list[path[level - 1]!.at]! : undefined;
    if (outer?.kind === "loop") return false;
  }
  return false;
}

function ends(fn: FunctionIr, loop: Loop, path: readonly { list: Statement[]; at: number }[]): boolean {
  let condition = loop.condition;
  while (condition.kind === "binary" && condition.operator === "&&") condition = condition.left;
  if (condition.kind !== "binary" || condition.left.kind !== "variable") return false;
  const { operator, left, right } = condition;
  const up = operator === "<" || operator === "<=";
  if (!up && operator !== ">" && operator !== ">=") return false;
  const counter = left.variable;
  if (left.type !== counter.type || (counter.type !== "bigint" && counter.type !== "number")) return false;

  const [first, ...more] = writes([loop], counter);
  // The step runs in every round: it is the update of a `for`, or a statement of the body of a `while` itself.
  const every = loop.form === "for" ? loop.update : loop.body;
  if (!first || more.length > 0 || !every.includes(first)) return false;
  const step = first.value;
  if (step.kind !== "binary" || step.operator !== (up ? "+" : "-")) return false;
  if (!((isVariable(step.left, counter) && isOne(step.right)) || (up && isOne(step.left) && isVariable(step.right, counter)))) return false;

  if (counter.type === "bigint") {
    return typeof literal(right) === "bigint" || (right.kind === "variable" && right.variable !== counter && holds(fn, loop, right.variable));
  }
  return isSafe(fn, loop, right) && entersSafe(fn, loop, counter, path);
}

/** The places of the loops of the function itself that are not shown to end, in source order. */
export function unendingLoops(fn: FunctionIr): SourcePosition[] {
  const found: SourcePosition[] = [];
  const walk = (list: Statement[], above: readonly { list: Statement[]; at: number }[]) => list.forEach((statement, at) => {
    const path = [...above, { list, at }];
    if (statement.kind === "loop" && !ends(fn, statement, path)) found.push(statement.span);
    for (const inner of listsOf(statement)) walk(inner, path);
  });
  walk(fn.body, []);
  return found;
}
