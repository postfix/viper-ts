import { readFileSync } from "node:fs";
import { setImmediate as turn } from "node:timers/promises";
import { Ajv } from "ajv";

export class JsonInputError extends Error {
  readonly kind: "too_large" | "invalid_utf8" | "syntax" | "duplicate_key" | "schema";
  constructor(kind: JsonInputError["kind"], message: string) {
    super(message);
    this.name = "JsonInputError";
    this.kind = kind;
  }
}

export interface ParseOptions {
  maxBytes: number;
  validate: (value: unknown) => string | null;
}

// ignoreBOM keeps a byte order mark in the text, so that JSON.parse refuses it.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function read(bytes: Uint8Array, maxBytes: number): { text: string; value: unknown } {
  if (bytes.length > maxBytes) {
    throw new JsonInputError("too_large", `Input is larger than ${maxBytes} bytes`);
  }
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    throw new JsonInputError("invalid_utf8", "Input is not valid UTF-8");
  }
  try {
    return { text, value: JSON.parse(text) };
  } catch (error) {
    // Node quotes the text around some syntax errors, also from the middle of a path, and the message
    // can go into a receipt.
    const message = (error as Error).message.replace(/ (\.\.\.)?"[\s\S]*is not valid JSON$/, " the text is not valid JSON");
    throw new JsonInputError("syntax", message);
  }
}

function check<T>(value: unknown, validate: ParseOptions["validate"]): T {
  const problem = validate(value);
  if (problem !== null) throw new JsonInputError("schema", problem);
  return value as T;
}

export function parseJson<T>(bytes: Uint8Array, options: ParseOptions): T {
  return check(read(bytes, options.maxBytes).value, options.validate);
}

// JSON.parse keeps the last of two equal keys without saying so. The scanner is
// loaded here only, so that parseJson runs before the package has been checked.
async function refuseDuplicateKeys(text: string): Promise<void> {
  const { createScanner } = await import("typescript/ast/scanner");
  const { SyntaxKind } = await import("typescript/ast");
  const scanner = createScanner(true, undefined, text);
  const objects: Set<string>[] = [];
  let token = "";
  let count = 0;
  // The text has already passed JSON.parse: a ":" always follows a key of the innermost object.
  for (let kind = scanner.scan(); kind !== SyntaxKind.EndOfFile; kind = scanner.scan()) {
    if (kind === SyntaxKind.OpenBraceToken) objects.push(new Set());
    else if (kind === SyntaxKind.CloseBraceToken) objects.pop();
    else if (kind === SyntaxKind.ColonToken) {
      const key: string = JSON.parse(token);
      const keys = objects.at(-1)!;
      if (keys.has(key)) throw new JsonInputError("duplicate_key", `Duplicate key ${token}`);
      keys.add(key);
      // A signal is handled from the event loop, and a long text has millions of keys.
      if (++count % 100_000 === 0) await turn();
    }
    token = scanner.getTokenText();
  }
}

// The "{", "[", "," and ":" of a JSON text outside its strings, which stand for its values: what reading it costs
// grows with them. The ":" among them stand for its keys. The keys are added to `names`, when given, up to one
// more than `most`.
export function structureOf(bytes: Uint8Array, names?: Set<string>, most = Infinity): { marks: number; keys: number } {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let marks = 0;
  let keys = 0;
  // Of the last string.
  let start = 0;
  let end = 0;
  for (let i = 0; i < text.length; i++) {
    const byte = text[i];
    if (byte === 0x22) {
      // To the quote that ends the string. indexOf passes a long string at once, but costs much for each call. So
      // after a quote that a backslash escapes, where many more may be near, the rest is read byte by byte.
      start = i + 1;
      i = text.indexOf(0x22, start);
      if (i < 0) break;
      if (text[i - 1] === 0x5c) {
        while (text[i - 1] === 0x5c) i--;
        for (; i < text.length && text[i] !== 0x22; i++) if (text[i] === 0x5c) i++;
      }
      end = i;
    } else if (byte === 0x7b || byte === 0x5b || byte === 0x2c) {
      marks++;
    } else if (byte === 0x3a) {
      marks++;
      keys++;
      if (names && names.size <= most) names.add(text.toString("latin1", start, end));
    }
  }
  return { marks, keys };
}

// The keys of all objects of a value. Without recursion, as a text can nest millions of levels.
async function keysOf(value: unknown): Promise<number> {
  let count = 0;
  const todo = [value];
  while (todo.length > 0) {
    const next = todo.pop();
    if (next === null || typeof next !== "object") continue;
    if (Array.isArray(next)) {
      for (const one of next) if (typeof one === "object") todo.push(one);
      continue;
    }
    for (const key in next) {
      // A signal is handled from the event loop, and a long text has millions of keys.
      if (++count % 100_000 === 0) await turn();
      const one = (next as Record<string, unknown>)[key];
      if (typeof one === "object") todo.push(one);
    }
  }
  return count;
}

export async function parseProjectJson<T>(bytes: Uint8Array, options: ParseOptions): Promise<T> {
  const { text, value } = read(bytes, options.maxBytes);
  await turn();
  // JSON.parse keeps the last of two equal keys without saying so, and the text then has more keys than the value.
  // Only then is the text scanned, which takes several times as long as to parse it.
  if (await keysOf(value) !== structureOf(bytes).keys) await refuseDuplicateKeys(text);
  // Between the parts that take long. JSON.parse and the check run without a turn.
  await turn();
  return check(value, options.validate);
}

// The check of parseProjectJson without the package, for a run whose tools did not pass their check. It keeps
// no position and only has to be right about a small file that JSON.parse accepts.
export function parsePlainJson<T>(bytes: Uint8Array, options: ParseOptions): T {
  const { text, value } = read(bytes, options.maxBytes);
  const objects: Set<string>[] = [];
  let token = "";
  // Unrolled, so that a long string needs no backtracking.
  for (const [found] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"|[{}:]/g)) {
    if (found === "{") objects.push(new Set());
    else if (found === "}") objects.pop();
    else if (found === ":") {
      const key: string = JSON.parse(token);
      const keys = objects.at(-1)!;
      if (keys.has(key)) throw new JsonInputError("duplicate_key", `Duplicate key ${token}`);
      keys.add(key);
    }
    token = found;
  }
  return check(value, options.validate);
}

// "referenced" names the schemas whose definitions the named one refers to.
export function loadSchema(name: string, ...referenced: string[]): (value: unknown) => string | null {
  // src/ and dist/ are both one level below the folder that holds schemas/.
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../schemas/${name}.schema.json`, import.meta.url), "utf8"));
  const ajv = new Ajv({ schemas: referenced.map(read) });
  const validate = ajv.compile(read(name));
  return (value) => {
    if (validate(value)) return null;
    const unknown = validate.errors?.[0]?.params.additionalProperty;
    return ajv.errorsText(validate.errors) + (unknown === undefined ? "" : `: ${JSON.stringify(unknown)}`);
  };
}

export function stableStringify(value: unknown): string {
  // The first round trip applies the rules of JSON.stringify (undefined, toJSON).
  return write(JSON.parse(JSON.stringify(value)));
}

// Written by hand: an object cannot keep keys such as "10" and "2" in sorted order.
function write(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(write).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const object = value as Record<string, unknown>;
  const members = Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${write(object[key])}`);
  return `{${members.join(",")}}`;
}
