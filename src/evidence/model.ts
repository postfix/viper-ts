// Reads Silicon's `variables` counterexample. It is only a suggestion: replay checks what it says.
import type { Value, ValueType } from "../values.ts";
import type { Input } from "./input.ts";

// `name` is the Viper name of the parameter, such as v0_x. `entry` is null for a modeled field without an effect.
export type ModelParameter =
  | { name: string; type: ValueType }
  | { name: string; type: "record"; fields: { name: string; type: ValueType; entry: string | null }[] };

// Z3 writes a negative number as (- 5), and Silicon writes a stored literal as -5.
const BIGINT = /^(?:(0|-?[1-9][0-9]*)|\(- ([1-9][0-9]*)\))$/;

// The values of a number that Z3 writes by name, as their bits.
const NAMED = new Map([
  ["(_ NaN 11 53)", "7ff8000000000000"],
  ["(_ +zero 11 53)", "0000000000000000"],
  ["(_ -zero 11 53)", "8000000000000000"],
  ["(_ +oo 11 53)", "7ff0000000000000"],
  ["(_ -oo 11 53)", "fff0000000000000"],
]);
// Every other number: its sign, exponent and fraction.
const FP = /^\(fp \(_ bv([01]) 1\) \(_ bv(0|[1-9][0-9]{0,3}) 11\) \(_ bv(0|[1-9][0-9]{0,15}) 52\)\)$/;

function numberDigits(text: string): string | undefined {
  const found = FP.exec(text);
  if (!found) return NAMED.get(text);
  const [sign, exponent, fraction] = [BigInt(found[1]!), BigInt(found[2]!), BigInt(found[3]!)];
  // An infinity, a NaN and a zero have their names, so these fields do not stand for them.
  if (exponent > 2046n || fraction >= 1n << 52n || (exponent === 0n && fraction === 0n)) return undefined;
  return ((sign << 63n) | (exponent << 52n) | fraction).toString(16).padStart(16, "0");
}

function read(text: string, type: ValueType): Value | null {
  switch (type) {
    case "boolean":
      return text === "true" || text === "false" ? { type, value: text === "true" } : null;
    case "number": {
      const value = numberDigits(text);
      return value === undefined ? null : { type, value };
    }
    case "bigint": {
      const found = BIGINT.exec(text);
      return found && { type, value: found[1] ?? `-${found[2]}` };
    }
  }
}

// The input, or null when a parameter has no readable value.
export function readCounterexample(model: Record<string, string> | undefined, parameters: readonly ModelParameter[]): Input | null {
  if (model === undefined) return null;
  const values: Value[] = [];
  for (const { name, type } of parameters) {
    if (type === "record") throw new TypeError("records are not built yet");
    const value = Object.hasOwn(model, name) ? read(model[name]!, type) : null;
    if (value === null) return null;
    values.push(value);
  }
  return { arguments: values, objects: [] };
}
