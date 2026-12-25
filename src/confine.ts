// How the TypeScript compiler is started (R-SEC-03, doc/viper-ts-confinement-design.md). Every place that
// starts it takes a CompilerStart, so that none confines by default or forgets to.
import { join } from "node:path";
import { installedPrograms } from "./toolchain.ts";

export interface CompilerStart {
  // What the client starts in the compiler's place, such as viper-confine. It finds the compiler in
  // VIPER_TS_COMPILER. Without it the compiler is started directly.
  program?: string;
}

// The compiler itself, unconfined and with the standard error of this process. Only tests pass it.
export const DIRECT: CompilerStart = {};

// The options of the client for the compiler at `compiler`, or for the installed one.
export function clientOptions({ program }: CompilerStart, compiler?: string): { tsserverPath?: string } {
  if (program === undefined) return compiler === undefined ? {} : { tsserverPath: compiler };
  // The client starts its program with the environment of this process.
  process.env.VIPER_TS_COMPILER = compiler ?? join(installedPrograms().typescriptPlatform, "lib", "tsc");
  return { tsserverPath: program };
}
