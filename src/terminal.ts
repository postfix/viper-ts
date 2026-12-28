import { rmSync } from "node:fs";

// Project text could control the terminal: C1 controls and DEL, and what changes the direction of text.
export const TERMINAL = /[\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
// Also the other controls, except line feed and tab. JSON.stringify has escaped these in the output.
const CONTROLS = /[\x00-\x08\x0b-\x1f]/g;

// In JSON this leaves the value the same.
export const escaped = (text: string, pattern: RegExp) =>
  text.replace(pattern, (one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, "0")}`);

// A receipt is made to be passed on, so no message in it names an absolute folder. A text that another
// program wrote ends before the first one: a folder name can hold spaces, so there is no safe place to go on.
export const withoutFolders = (text: string) => text.replace(/(?<![\w.~-])\/(?=[^\s/"'])[\s\S]*/, "<path>");

// A message can repeat names of the project, which can be of any length. Its start and its end say most, so the
// middle is left out. In one receipt 100 targets can have 101 messages each.
const MAX_MESSAGE = 500;
const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

export function shortened(text: string): string {
  if (text.length <= MAX_MESSAGE) return text;
  const mark = (left: number) => ` [... ${left} characters left out ...] `;
  const keep = MAX_MESSAGE - mark(text.length).length;
  const end = keep >> 1;
  let head = keep - end;
  if (head > 0 && isHighSurrogate(text.charCodeAt(head - 1)) && isLowSurrogate(text.charCodeAt(head))) head--;
  let tail = text.length - end;
  if (tail > 0 && tail < text.length && isHighSurrogate(text.charCodeAt(tail - 1)) && isLowSurrogate(text.charCodeAt(tail))) tail++;
  // Copied: a part of a string can keep the whole one in memory.
  return Buffer.from(text.slice(0, head) + mark(tail - head) + text.slice(tail)).toString();
}

// For an error whose text Viper-TS did not write. Node's text of a system error names the path, so only the
// code is given. The stack, for standard error, still has the whole text.
export function portableMessage(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return typeof code === "string" ? code : withoutFolders(typeof message === "string" ? message : String(error));
}

// What Node, the compiler and Java say when the system refuses them a thread, a process or memory. What a program
// says can name folders, so a report has this one sentence and nothing of it.
const REFUSALS = /failed to create new OS thread|Resource temporarily unavailable|unable to create (?:new )?native thread|pthread_create failed|Cannot allocate memory/i;
export const REFUSED = "the system refused a new thread, process or memory";

/** The characters that the search for a refused `spawn` has read. */
export const refusalWork = { read: 0 };

// A line that says `spawn … EAGAIN` or `ENOMEM`. Each line is read once: as one pattern, `spawn (?:.* )?E…` would
// read the line again from each `spawn `.
function spawnRefused(text: string): boolean {
  return text.split(/[\n\r\u2028\u2029]/).some((line) => {
    refusalWork.read += line.length;
    const at = line.search(/spawn /i);
    return at >= 0 && / E(?:AGAIN|NOMEM)\b/i.test(line.slice(at + "spawn".length));
  });
}

// REFUSED, where the text or the error says so.
export function refusal(said: unknown): typeof REFUSED | undefined {
  const { message } = (said ?? {}) as { message?: unknown };
  const text = typeof message === "string" ? message : String(said);
  return REFUSALS.test(text) || spawnRefused(text) ? REFUSED : undefined;
}

// The stack names folders of this computer: for standard error only, never for a receipt.
export function printStack(error: unknown): void {
  const text = String((error as Error | undefined)?.stack ?? error);
  process.stderr.write(`${escaped(escaped(text, CONTROLS), TERMINAL)}\n`);
}

// A folder that cannot be removed is named and stays: it must not replace the result of the command.
export function removeFolderOrName(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch (error) {
    process.stderr.write(`${escaped(escaped(`${folder} was not removed: ${(error as Error).message}`, CONTROLS), TERMINAL)}\n`);
  }
}
