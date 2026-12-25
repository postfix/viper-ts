// Stand-ins for the lowering, the writing of the program and the search of an input of a caller, which are not
// built yet, so that a whole run with calls can be tested. A caller here has the parameters, the clauses and the
// body of its callees, `(x: bigint): bigint`, with its calls before that body. Its calls are read and checked by
// the program itself. Import this first, and then verify.ts with import(). Only analysis.ts gets the stand-ins.
import { registerHooks } from "node:module";
import type { CallExpression, Identifier } from "typescript/ast";
import { lowerFunction as realLower, type Callee } from "../../../src/lower/lower.ts";
import type { FunctionIr, Statement } from "../../../src/lower/ir.ts";
import * as emit from "../../../src/silver/emit.ts";
import { findInput as realFind } from "../../../src/evidence/witness.ts";

export async function lowerFunction(...args: Parameters<typeof realLower>): Promise<FunctionIr> {
  const [found, , , , , calls = new Map<CallExpression, Callee>()] = args;
  if (calls.size === 0) return realLower(...args);
  const callees = [...new Map([...calls.values()].map((one) => [one.target, one])).values()];
  const { fn } = callees[0]!;
  const sites = [...calls].map(([node, { target }]): Statement => {
    const span = found.position(node);
    const value = {
      kind: "call" as const, callee: callees.findIndex((one) => one.target === target), type: fn.returnType, span,
      arguments: fn.parameters.map((variable) => ({ kind: "variable" as const, variable, type: variable.type, span })),
    };
    return { kind: "evaluate", value, span };
  });
  return { ...fn, name: (found.node.name as Identifier).text, callees, body: [...sites, ...fn.body] };
}

const withoutCalls = (fn: FunctionIr): FunctionIr => ({ ...fn, callees: [], body: fn.body.filter(({ kind }) => kind !== "evaluate") });

// The length of the program and of the precondition program of each function, as a run counts them together.
export const lengths = new Map<string, number>();

export function emitProgram(fn: FunctionIr, options?: { maxBytes?: number }): ReturnType<typeof emit.emitProgram> {
  const program = emit.emitProgram(withoutCalls(fn), options);
  const transfers = fn.body.flatMap((s) => (s.kind === "evaluate" ? [s] : [])).map(({ span, value }, i) => ({
    id: `call_transfer:${i}`, kind: "call_transfer" as const, callee: { index: value.callee }, sourceSpan: span,
    silverSpan: { startLine: 1000 + i, startColumn: 1, endLine: 1000 + i, endColumn: 2 },
  }));
  lengths.set(fn.name, program.text.length + emit.emitPrecondition(withoutCalls(fn)).text.length);
  return { ...program, obligations: [...program.obligations, ...(transfers as typeof program.obligations)] };
}
export const emitPrecondition = (fn: FunctionIr) => emit.emitPrecondition(withoutCalls(fn));
export const modelParameters = (fn: FunctionIr) => emit.modelParameters(withoutCalls(fn));
export const textProblem = () => undefined;
export const findInput: typeof realFind = (fn, ...rest) => realFind(withoutCalls(fn), ...rest);

// Each import of analysis.ts that has a stand-in, and the names that the stand-in replaces.
const STANDS: Record<string, string[]> = {
  "./lower/lower.ts": ["lowerFunction"],
  "./silver/emit.ts": ["emitProgram", "emitPrecondition", "modelParameters"],
  "./silver/text.ts": ["textProblem"],
  "./evidence/witness.ts": ["findInput"],
};
const source = new URL("../../../src/", import.meta.url);
const analysis = new URL("analysis.ts", source).href;
const PREFIX = "viper-ts-stand:";

registerHooks({
  resolve: (specifier, context, next) =>
    context.parentURL === analysis && Object.hasOwn(STANDS, specifier)
      ? { url: PREFIX + specifier, shortCircuit: true }
      : next(specifier, context),
  load: (url, context, next) => {
    if (!url.startsWith(PREFIX)) return next(url, context);
    const specifier = url.slice(PREFIX.length);
    const real = JSON.stringify(new URL(specifier, source).href);
    return {
      format: "module", shortCircuit: true,
      source: `export * from ${real};\nexport { ${STANDS[specifier]!.join(", ")} } from ${JSON.stringify(import.meta.url)};\n`,
    };
  },
});
