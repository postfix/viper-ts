// Whether a clause of ensures says something: an input that meets requires, and a result with the final values that
// `effects` allows, for which the clause is false. evaluate.ts computes it, so no prover is asked and none that
// gave up counts. Without one found, a probe asks Silicon whether the clause holds for every result.
import { clauseValue, concrete, argumentsOf, OutOfWork, Work } from "./evaluate.ts";
import { inputText, toFile, type ElementValue, type HeapObject, type Input } from "./evidence/input.ts";
import type { ClauseWitness } from "./evidence/receipt.ts";
import { candidates, satisfiesInTurns, valuesFor } from "./evidence/witness.ts";
import type { Clause, FunctionIr } from "./lower/ir.ts";
import { elementOf, type ArrayKind, type Value, type ValueType } from "./values.ts";

// A deterministic search, so verify and reproduce find the same: by counted work and no time.
const INPUTS = 64;
const TRIES = 4_000;
const WORK = 2_000_000;
// The values of one witness together, so that the receipt keeps it.
const MAX_WITNESS_TEXT = 4 * 1024;

// A part of an object that the function may write.
interface Slot { object: string; key: string; element: boolean; values: ElementValue[] }

function slotsOf(fn: FunctionIr, { arguments: args, objects }: Input): Slot[] {
  const byId = new Map(objects.map((object) => [object.id, object]));
  const fields = new Map(fn.fields.map((field) => [field.name, field]));
  const found = new Map<string, Slot>();
  const field = (object: string, name: string) => {
    const { type, literals, nullable } = fields.get(name)!;
    found.set(`${object} .${name}`, { object, key: name, element: false, values: valuesFor(fn, type, literals, nullable) });
  };
  const referred = (parameter: number) => {
    const argument = args[parameter]!;
    return argument.type === "record" ? byId.get(argument.ref) : undefined;
  };
  for (const effect of fn.effects) {
    const object = referred(effect.parameter);
    if (effect.mode === "write" && object) field(object.id, effect.field);
  }
  for (const { parameter, mode } of fn.elementEffects ?? []) {
    const object = referred(parameter);
    if (mode !== "write" || !object?.elements) continue;
    const { type: array, literals, nullable } = fn.parameters[parameter]!;
    const type = elementOf(array as ArrayKind);
    // An element of an array of records can be any of the records that the array has.
    const values: ElementValue[] = type === "record" ? object.elements : valuesFor(fn, type as ValueType, literals, nullable);
    object.elements.forEach((_, i) => found.set(`${object.id} ${i}`, { object: object.id, key: String(i), element: true, values }));
  }
  for (const effect of fn.elementFieldEffects ?? []) {
    const object = referred(effect.parameter);
    if (effect.mode !== "write" || !object?.elements) continue;
    for (const element of object.elements) if (element.type === "record") field(element.ref, effect.field);
  }
  return [...found.values()];
}

// The objects after the call, with `change` in the slots that it names.
function heapWith({ objects }: Input, change: ReadonlyMap<Slot, ElementValue>): HeapObject[] {
  const heap = objects.map((object): HeapObject => (object.elements
    ? { id: object.id, length: object.elements.length, elements: Object.fromEntries(object.elements.map((value, i) => [i, value])) }
    : { id: object.id, fields: { ...object.fields } }));
  const byId = new Map(heap.map((object) => [object.id, object]));
  for (const [{ object, key, element }, value] of change) {
    const target = byId.get(object)!;
    if (element) (target as { elements: Record<string, ElementValue> }).elements[key] = value;
    else (target as { fields: Record<string, ElementValue> }).fields[key] = value;
  }
  return heap;
}

// What the call can leave: nothing changed, then one part changed, then all of them.
function* changes(slots: Slot[]): Generator<ReadonlyMap<Slot, ElementValue>> {
  yield new Map();
  for (const slot of slots) for (const value of slot.values) yield new Map([[slot, value]]);
  const longest = Math.max(0, ...slots.map(({ values }) => values.length));
  for (let k = 0; k < longest; k++) yield new Map(slots.map((slot) => [slot, slot.values[(k + 1) % slot.values.length]!]));
}

async function witnessOf(
  clause: Clause, fn: FunctionIr, inputs: readonly Input[], results: readonly Value[],
): Promise<ClauseWitness | undefined> {
  const work = new Work(WORK);
  let tries = 0;
  try {
    for (const input of inputs) {
      const slots = slotsOf(fn, input);
      for (const change of changes(slots)) {
        const heap = slots.length > 0 ? heapWith(input, change) : undefined;
        const values = argumentsOf(input, heap, work);
        for (const result of results) {
          if (++tries > TRIES) return undefined;
          if (clauseValue(clause, values, work, concrete(result)) !== false) continue;
          return { input: toFile(input), result, ...(heap && change.size > 0 && { final: heap }) };
        }
      }
    }
  } catch (error) {
    if (!(error instanceof OutOfWork)) throw error;
  }
  return undefined;
}

/** For each clause of ensures, in their order, the values that show that it can be false, or undefined. */
export async function clauseWitnesses(fn: FunctionIr): Promise<(ClauseWitness | undefined)[]> {
  if (fn.ensures.length === 0) return [];
  const inputs: Input[] = [];
  const work = new Work(WORK);
  try {
    for (const input of candidates(fn)) {
      if (inputText(input) <= MAX_WITNESS_TEXT && (await satisfiesInTurns(fn.requires, input, work))) inputs.push(input);
      if (inputs.length === INPUTS) break;
    }
  } catch (error) {
    if (!(error instanceof OutOfWork)) throw error;
  }
  const results = valuesFor(fn, fn.returnType, fn.returnLiterals, fn.returnNullable);
  const found: (ClauseWitness | undefined)[] = [];
  for (const clause of fn.ensures) found.push(await witnessOf(clause, fn, inputs, results));
  return found;
}
