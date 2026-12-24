// The check of the text of a program with loops and calls (M4 design). `fn` is the typed form before the
// temporaries.
import type { FunctionIr } from '../lower/ir.ts';

export function textProblem(text: string, fn: FunctionIr): string | undefined {
  throw new TypeError('loops and calls are not built yet');
}
