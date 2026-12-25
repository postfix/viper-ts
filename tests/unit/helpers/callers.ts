// Sees each program of a run on its way from the real emit.ts to analysis.ts: its length with that of the
// precondition program, as a run counts them together. A test can also change the text there, to stand for a
// fault of emit.ts. Import this first, and then verify.ts with import().
import { registerHooks } from "node:module";
import type { FunctionIr } from "../../../src/lower/ir.ts";
import * as emit from "../../../src/silver/emit.ts";

export const lengths = new Map<string, number>();
export const fault: {
  change?: (text: string) => string;
  program?: (program: ReturnType<typeof emit.emitProgram>) => ReturnType<typeof emit.emitProgram>;
} = {};

export function emitProgram(fn: FunctionIr, options?: { maxBytes?: number }): ReturnType<typeof emit.emitProgram> {
  const program = emit.emitProgram(fn, options);
  lengths.set(fn.name, program.text.length + emit.emitPrecondition(fn).text.length);
  const changed = fault.change ? { ...program, text: fault.change(program.text) } : program;
  return fault.program ? fault.program(changed) : changed;
}

const source = new URL("../../../src/", import.meta.url);
const analysis = new URL("analysis.ts", source).href;
const SEEN = "viper-ts-seen:emit";
const real = JSON.stringify(new URL("silver/emit.ts", source).href);

registerHooks({
  resolve: (specifier, context, next) =>
    context.parentURL === analysis && specifier === "./silver/emit.ts" ? { url: SEEN, shortCircuit: true } : next(specifier, context),
  load: (url, context, next) =>
    url === SEEN
      ? { format: "module", shortCircuit: true, source: `export * from ${real};\nexport { emitProgram } from ${JSON.stringify(import.meta.url)};\n` }
      : next(url, context),
});
