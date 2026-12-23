// Reads Silicon's `variables` counterexample. It is only a suggestion: replay checks what it says.
import type { ValueType } from "../values.ts";
import type { Value } from "./receipt.ts";

// `name` is the Viper name of the parameter, such as v0_x.
export interface ModelParameter { name: string; type: ValueType }

// Z3 writes a negative number as (- 5), and Silicon writes a stored literal as -5.
const NUMBER = /^(?:(0|-?[1-9][0-9]*)|\(- ([1-9][0-9]*)\))$/;

function read(text: string, type: ValueType): Value | null {
  if (type === "number") throw new Error("number is not built yet");
  if (type === "boolean") return text === "true" || text === "false" ? { type, value: text === "true" } : null;
  const found = NUMBER.exec(text);
  return found && { type, value: found[1] ?? `-${found[2]}` };
}

// The inputs in parameter order, or null when a parameter has no readable value.
export function readCounterexample(model: Record<string, string> | undefined, parameters: readonly ModelParameter[]): Value[] | null {
  if (model === undefined) return null;
  const values: Value[] = [];
  for (const { name, type } of parameters) {
    const value = Object.hasOwn(model, name) ? read(model[name]!, type) : null;
    if (value === null) return null;
    values.push(value);
  }
  return values;
}
