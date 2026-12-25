// Counts what a run with calls writes: the length of the program and of the precondition program of each
// function, as a run counts them together. Nothing is replaced: analysis.ts gets the real emit.ts, with each
// program seen on its way. Import this first, and then verify.ts with import().
import { registerHooks } from "node:module";
import type { FunctionIr } from "../../../src/lower/ir.ts";
import * as emit from "../../../src/silver/emit.ts";

export const lengths = new Map<string, number>();

export function emitProgram(fn: FunctionIr, options?: { maxBytes?: number }): ReturnType<typeof emit.emitProgram> {
  const program = emit.emitProgram(fn, options);
  lengths.set(fn.name, program.text.length + emit.emitPrecondition(fn).text.length);
  return program;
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
