// Runs the typed form of a target on concrete inputs and evaluates the clauses of its invariants and of its
// callees' preconditions where they stand (M4 design "What a rejected invariant means"). It runs the body as it
// is before the temporaries, with the bigint and number of the host, and no code of the project. It never sees
// the Viper program or what Silicon and Z3 answered.
import { setImmediate } from "node:timers/promises";
import {
  inputValues, CLAUSE_WORK, clauseEnvironment, evaluate, isDivisionByZero, isNegativeExponent, OutOfWork, Work,
  type ArrayObject, type Concrete, type Environment, type Operand, type RecordObject, JS_NULL, JS_UNDEFINED } from "../evaluate.ts";
import { stableStringify } from "../json.ts";
import type { Clause, Expression, FunctionIr, Statement, Variable } from "../lower/ir.ts";
import { numberText, stringText } from "../values.ts";
import type { Outcome } from "./container.ts";
import { toFile, type FileInput, type HeapObject, type Input } from "./input.ts";
import type { SourcePosition, Value } from "./receipt.ts";
import { judgeable } from "./replay.ts";

export interface FalseClause {
  kind: 'invariant' | 'call_requires';
  /** `invariants[i].clauses[j]`, or `requires[j]` of the callee. */
  clauseId: string;
  /** The index in `fn.callees`. */
  callee?: number;
  /** The loop or the call. */
  span: SourcePosition;
  /** 0 at the first test of the condition, each time the loop is entered; null for a call. */
  iteration: number | null;
  /** The scalar variables in scope, or the scalar arguments. */
  state: { name: string; value: Value }[];
}

// How a run of the body ends where JavaScript throws.
type Thrown = 'division-by-zero' | 'negative-exponent';

export type Trace = { end: 'returned'; value: Value; heap: HeapObject[]; first?: FalseClause }
  | { end: Thrown; first?: FalseClause }
  | { end: 'work' | 'too-large' | 'no-value'; first?: FalseClause };

export interface TraceReport { status: 'clause_false' | 'nothing_found' | 'not_finished'; input?: FileInput; first?: FalseClause }

// The work of one input and of one target, and the levels of calls, statements and operands in one another,
// which keep the stack of the process out of the result.
const INPUT_WORK = 5_000_000;
const TARGET_WORK = 50_000_000;
const MAX_LEVELS = 1_000;

// Why a run of the body ends before it returns.
class Stop extends Error {
  readonly end: Thrown | "too-large" | "no-value" | "work";
  constructor(end: Stop["end"]) {
    super(end);
    this.end = end;
  }
}

// An expression with each call replaced by the number of its place in the expression, so that the one who is
// called knows which call it is: its span, and how many levels deep it stands.
interface Site { callee: number; span: SourcePosition; level: number }
interface Prepared { expression: Expression; height: number; sites: Site[] }

const known = new WeakMap<Expression, Prepared>();

function prepared(root: Expression): Prepared {
  let found = known.get(root);
  if (found) return found;
  const sites: Site[] = [];
  let height = 0;
  const walk = (node: Expression, level: number): Expression => {
    height = Math.max(height, level);
    const inner = (part: Expression) => walk(part, level + 1);
    switch (node.kind) {
      case "literal":
      case "variable":
      case "field": return node;
      case "unary":
      case "wrap":
      case "length":
      case "array-length":
      case "narrow": return { ...node, operand: inner(node.operand) };
      case "element-field": return { ...node, object: inner(node.object) as typeof node.object };
      case "element": return { ...node, array: inner(node.array), index: inner(node.index) };
      case "binary": return { ...node, left: inner(node.left), right: inner(node.right) };
      case "conditional":
        return { ...node, condition: inner(node.condition), whenTrue: inner(node.whenTrue), whenFalse: inner(node.whenFalse) };
      case "array-literal": return { ...node, elements: node.elements.map(inner) };
      case "quantifier": return { ...node, body: inner(node.body),
        ranges: node.ranges.map(({ variable, start, end }) => ({ variable, start: inner(start), end: inner(end) })) };
      case "allocate": return { ...node, fields: node.fields.map(({ name, value }) => ({ name, value: inner(value) })) };
      case "call": {
        const at = sites.push({ callee: node.callee, span: node.span, level }) - 1;
        return { ...node, callee: at, arguments: node.arguments.map(inner) };
      }
    }
  };
  found = { expression: walk(root, 1), height, sites };
  known.set(root, found);
  return found;
}

function encode(value: Concrete): Value {
  if (value === JS_NULL) return { type: "null" };
  if (value === JS_UNDEFINED) return { type: "undefined" };
  switch (typeof value) {
    case "bigint": return { type: "bigint", value: String(value) };
    case "boolean": return { type: "boolean", value };
    case "number": return { type: "number", value: numberText(value) };
    case "string": return { type: "string", value: stringText(value) };
    default: throw new TypeError("a marker that is neither null nor undefined");
  }
}

// What holds the array and the index of an update. No variable of the program has a negative index.
const HELD_ARRAY: Variable = { kind: "temporary", index: -1, name: "", type: "number" };
const HELD_INDEX: Variable = { kind: "temporary", index: -2, name: "", type: "number" };

const updates = new WeakMap<Expression, Expression>();

// The value of an update, which reads the element by the very array and index of the statement: read from what
// holds them, as JavaScript computes both once.
function updateValue(statement: Extract<Statement, { kind: "write-element" }>): Expression {
  let found = updates.get(statement.value);
  if (found) return found;
  const read = (of: Expression, variable: Variable): Expression => ({ kind: "variable", variable, type: of.type, span: of.span });
  const walk = (node: Expression): Expression => {
    if (node.kind === "element" && node.array === statement.array && node.index === statement.index) {
      return { ...node, array: read(node.array, HELD_ARRAY), index: read(node.index, HELD_INDEX) };
    }
    if (node.kind === "binary") return { ...node, left: walk(node.left), right: walk(node.right) };
    if (node.kind === "conditional") {
      return { ...node, condition: walk(node.condition), whenTrue: walk(node.whenTrue), whenFalse: walk(node.whenFalse) };
    }
    if (node.kind === "unary" || node.kind === "wrap" || node.kind === "narrow") return { ...node, operand: walk(node.operand) };
    return node;
  };
  updates.set(statement.value, (found = walk(statement.value)));
  return found;
}

// One for each variable, also when two nodes hold two objects for it.
const key = ({ kind, index }: Variable) => `${kind}:${index}`;

export function traceFunction(fn: FunctionIr, input: Input, work: Work): Trace {
  let first: FalseClause | undefined;

  const falseClause = (clauses: readonly Clause[], environment: Environment): Clause | undefined =>
    clauses.find((clause) => {
      work.charge(CLAUSE_WORK);
      // A clause without a value is neither true nor false.
      return evaluate(clause.expression, environment, work) === false;
    });

  // One call of a function, the target or a callee. `level` is that at which it was called.
  function execute(running: FunctionIr, args: readonly Operand[], level: number, top: boolean): Concrete {
    const values = new Map<string, { variable: Variable; value: Operand }>();
    const set = (variable: Variable, value: Operand) => values.set(key(variable), { variable, value });
    running.parameters.forEach((parameter, i) => set(parameter, args[i]!));
    const variable = (wanted: Variable): Operand => {
      const found = values.get(key(wanted));
      if (!found) throw new Error(`The variable ${wanted.name} has no value`);
      return found.value;
    };

    let heldElement: { expression: Expression; object: RecordObject } | undefined;
    const value = (expression: Expression, at: number): Operand => {
      const { expression: tree, height, sites } = prepared(expression);
      if (at + height > MAX_LEVELS) throw new Stop("work");
      return evaluate(tree, {
        variable,
        ...(heldElement && { element: (read: Expression) => read.span === heldElement!.expression.span ? heldElement!.object : undefined }),
        noValue: (why) => { throw new Stop(why); },
        // A new object has no state at entry.
        allocate: (fields) => ({ entry: new Map(), current: fields }),
        call: (site, given) => call(sites[site]!, given, at + sites[site]!.level),
      }, work)!;
    };

    // Only the calls of the target itself are judged: the callees are proved.
    const call = ({ callee, span }: Site, given: readonly Operand[], at: number): Concrete => {
      const called = running.callees[callee]!.fn;
      if (top && !first) {
        // The objects as they are at the call, which is what "old" would mean there too. One object stays one.
        const present = new Map<RecordObject | ArrayObject, RecordObject | ArrayObject>();
        const viewOf = (one: Operand | undefined, recordArray = false): Operand | undefined => {
          if (typeof one !== "object") return one;
          const known = present.get(one);
          if (known) return known;
          const current = one.current;
          let view: RecordObject | ArrayObject;
          if (recordArray && Array.isArray(current)) {
            work.charge(Object.keys(current).length);
            const elements = current.map((element) => viewOf(element)) as ArrayObject["current"];
            view = { entry: elements, current: elements };
          } else {
            view = { entry: current, current } as RecordObject | ArrayObject;
          }
          present.set(one, view);
          return view;
        };
        const seen = given.map((one, i) => viewOf(one, called.parameters[i]?.type === "record[]")!);
        const broken = falseClause(called.requires, clauseEnvironment(seen));
        if (broken) {
          const state = called.parameters.flatMap(({ name }, i) => {
            const one = given[i]!;
            return typeof one === "object" ? [] : [{ name, value: encode(one) }];
          });
          first = { kind: "call_requires", clauseId: broken.id, callee, span, iteration: null, state };
        }
      }
      return execute(called, given, at, false);
    };

    // The scalar variables that have a value. A later one of a name hides an earlier one, as the copy does
    // the parameter that the body assigns.
    const state = () => {
      const byName = new Map<string, Value>();
      for (const { variable: one, value: held } of values.values()) {
        // What an update holds is no variable of the source.
        if (typeof held !== "object" && one.index >= 0) byName.set(one.name, encode(held));
      }
      return [...byName].map(([name, held]) => ({ name, value: held }));
    };

    // Runs a list of statements, and returns the value of a `return` in it. The variables that the list
    // declares are gone behind it.
    function block(statements: readonly Statement[], at: number): Concrete | undefined {
      const declared: string[] = [];
      for (const statement of statements) {
        work.charge(1);
        if (at > MAX_LEVELS) throw new Stop("work");
        const result = run(statement, at, declared);
        if (result !== undefined) return result;
      }
      for (const one of declared) values.delete(one);
      return undefined;
    }

    function run(statement: Statement, at: number, declared: string[]): Concrete | undefined {
      switch (statement.kind) {
        case "assign": {
          const given = value(statement.value, at);
          // A variable starts with a value, so its first assignment is its declaration.
          if (!values.has(key(statement.variable))) declared.push(key(statement.variable));
          set(statement.variable, given);
          return undefined;
        }
        case "write":
        case "write-element-field": {
          const object = (statement.kind === "write" ? variable(statement.object) : value(statement.object, at)) as RecordObject;
          if (statement.kind === "write-element-field") heldElement = { expression: statement.object, object };
          const given = value(statement.value, at) as Concrete;
          heldElement = undefined;
          (object.current as Map<string, Concrete>).set(statement.field, given);
          return undefined;
        }
        case "write-element": {
          const array = value(statement.array, at) as ArrayObject;
          const index = value(statement.index, at) as number;
          if (statement.update) {
            set(HELD_ARRAY, array);
            set(HELD_INDEX, index);
          }
          const given = value(statement.update ? updateValue(statement) : statement.value, at) as Concrete | RecordObject;
          // Outside the array JavaScript makes a property, which no clause of the subset can read back.
          if (!(Number.isInteger(index) && index >= 0 && index < array.current.length)) throw new Stop("no-value");
          (array.current as (Concrete | RecordObject)[])[index] = given;
          return undefined;
        }
        case "evaluate":
          value(statement.value, at);
          return undefined;
        case "return":
          return value(statement.value, at) as Concrete;
        case "if":
          return block(value(statement.condition, at) ? statement.thenBody : statement.elseBody, at + 1);
        case "loop": {
          for (let iteration = 0; ; iteration++) {
            work.charge(1);
            if (top && !first) {
              const broken = falseClause(statement.invariants, { variable });
              if (broken) first = { kind: "invariant", clauseId: broken.id, span: statement.span, iteration, state: state() };
            }
            block(statement.test, at + 1);
            if (!value(statement.condition, at)) return undefined;
            const result = block(statement.body, at + 1) ?? block(statement.update, at + 1);
            if (result !== undefined) return result;
          }
        }
      }
    }

    const result = block(running.body, level + 1);
    if (result === undefined) throw new Error(`${running.name} ends without a return`);
    return result;
  }

  try {
    // With the input's objects as "final heap", entry and current are two maps: the body changes only the latter.
    const { args, objects } = inputValues(input, input.objects, work);
    const ids = new Map([...objects].map(([id, object]) => [object, id]));
    const result = execute(fn, args, 0, true);
    const heap = input.objects.map(({ id }): HeapObject => {
      const { current } = objects.get(id)!;
      if (!Array.isArray(current)) {
        return { id, fields: Object.fromEntries([...current as ReadonlyMap<string, Concrete>].map(([name, held]) => [name, encode(held)])) };
      }
      // Only the indexes that have a value, as the harness gives them.
      const list = current as ArrayObject["current"];
      const elements = Object.fromEntries(Object.entries(list).map(([index, held]) => {
        if (typeof held !== "object") return [index, encode(held!)];
        const ref = ids.get(held);
        if (ref === undefined) throw new Stop("no-value");
        return [index, { type: "record" as const, ref }];
      }));
      return { id, length: list.length, elements };
    });
    return { end: "returned", value: encode(result), heap, ...(first && { first }) };
  } catch (error) {
    if (!(error instanceof Stop) && !(error instanceof OutOfWork)) throw error;
    return { end: error instanceof Stop ? error.end : "work", ...(first && { first }) };
  }
}

type Finished = Extract<Trace, { end: "returned" }> | { end: Thrown; first?: FalseClause };

const RAISED: Record<Thrown, string> = { "division-by-zero": "divides by zero", "negative-exponent": "raises to a negative exponent" };

// What differs between Node and the trace of one input, or undefined: nothing, or an error that says nothing
// about the meaning of the source, such as one of Node's own limits.
function difference(outcome: Outcome, trace: Finished): string | undefined {
  if ("threw" in outcome) {
    const threw: Thrown | undefined = isDivisionByZero(outcome.threw) ? "division-by-zero"
      : isNegativeExponent(outcome.threw) ? "negative-exponent" : undefined;
    if (threw === undefined || trace.end === threw) return undefined;
    return `Node ${RAISED[threw]}, and the trace ${trace.end === "returned" ? "returns a value" : RAISED[trace.end]}`;
  }
  if (trace.end !== "returned") return `Node returns a value, and the trace ${RAISED[trace.end]}`;
  if (stableStringify(outcome.returned) !== stableStringify(trace.value)) return "Node and the trace return different values";
  return stableStringify(outcome.heap ?? []) === stableStringify(trace.heap) ? undefined : "Node and the trace leave different fields";
}

/** The traces of the inputs, each compared with what Node did with it: `ran` has null where it did nothing usable. */
export async function traceTarget(
  fn: FunctionIr, inputs: readonly Input[], ran: readonly (Outcome | null)[],
): Promise<TraceReport | { inconsistent: string }> {
  if (ran.length !== inputs.length) throw new TypeError("Each input of a trace needs its own outcome");
  let left = TARGET_WORK;
  let found: Pick<TraceReport, "input" | "first"> | undefined;
  let finished = true;
  for (const [i, input] of inputs.entries()) {
    const outcome = ran[i]!;
    const compared = outcome !== null && judgeable(fn, input, outcome);
    // Behind the first false clause only the inputs that Node ran are traced, for the comparison.
    if (found && !compared) continue;
    if (left <= 0) {
      finished = false;
      break;
    }
    // A signal is handled from the event loop.
    await setImmediate();
    const work = new Work(Math.min(INPUT_WORK, left));
    const trace = traceFunction(fn, input, work);
    left -= work.used;
    if (trace.first) found ??= { input: toFile(input), first: trace.first };
    // A narrowing without a value is rejected by the proof, and JavaScript goes on there with `null`.
    if (trace.end === "work" || trace.end === "too-large" || trace.end === "no-value") finished = false;
    else if (compared) {
      const problem = difference(outcome, trace as Finished);
      if (problem !== undefined) return { inconsistent: `${problem} for input ${i + 1} of ${inputs.length} of replay` };
    }
  }
  if (found) return { status: "clause_false", ...found };
  return { status: finished ? "nothing_found" : "not_finished" };
}
