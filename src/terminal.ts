// Project text could control the terminal: C1 controls and DEL, and what changes the direction of text.
export const TERMINAL = /[\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
// Also the other controls, except line feed and tab. JSON.stringify has escaped these in the output.
const CONTROLS = /[\x00-\x08\x0b-\x1f]/g;

// In JSON this leaves the value the same.
export const escaped = (text: string, pattern: RegExp) =>
  text.replace(pattern, (one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, "0")}`);

// The stack names folders of this computer: for standard error only, never for a receipt.
export function printStack(error: unknown): void {
  const text = String((error as Error | undefined)?.stack ?? error);
  process.stderr.write(`${escaped(escaped(text, CONTROLS), TERMINAL)}\n`);
}
