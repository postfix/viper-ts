import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { JsonInputError, loadSchema, parseJson, parseProjectJson, stableStringify, structureOf } from "../../src/json.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const anything = { maxBytes: 100, validate: () => null };
const kind = (expected: JsonInputError["kind"]) => (error: unknown) =>
  error instanceof JsonInputError && error.kind === expected;

test("parseJson returns the value", () => {
  assert.deepEqual(parseJson(bytes('{"a":[1,"é"]}'), anything), { a: [1, "é"] });
});

test("parseJson refuses oversized input, also valid input", () => {
  const options = { maxBytes: 4, validate: () => null };
  assert.equal(parseJson(bytes("1234"), options), 1234);
  assert.throws(() => parseJson(bytes("12345"), options), kind("too_large"));
});

test("parseJson refuses invalid UTF-8 instead of replacing it", () => {
  assert.throws(() => parseJson(new Uint8Array([0x22, 0xff, 0x22]), anything), kind("invalid_utf8"));
  assert.throws(() => parseJson(new Uint8Array([0x22, 0xc0, 0xaf, 0x22]), anything), kind("invalid_utf8"));
});

test("parseJson refuses comments, trailing commas and a byte order mark", () => {
  for (const text of ['{"a":1}//x', "/*x*/1", "[1,]", '{"a":1,}', "\ufeff1", ""]) {
    assert.throws(() => parseJson(bytes(text), anything), kind("syntax"), JSON.stringify(text));
  }
});

test("parseJson applies the validator and reports its text", () => {
  const validate = (value: unknown) => (value === 1 ? null : "not one");
  assert.equal(parseJson(bytes("1"), { maxBytes: 10, validate }), 1);
  assert.throws(
    () => parseJson(bytes("2"), { maxBytes: 10, validate }),
    (error: unknown) => kind("schema")(error) && (error as Error).message === "not one",
  );
});

test("parseProjectJson refuses a repeated key at any depth, also written with escapes", async () => {
  for (const text of [
    '{"a":1,"a":2}',
    '{"a":1,"a":1}',
    '{"x":[0,{"b":{"ensures":[],"ensures":[]}}]}',
    '{"a":1,"\\u0061":2}',
    '{"a\\/b":1,"a/b":2}',
    '{"":1,"":2}',
    '{"__proto__":1,"__proto__":2}',
    '{"a":{"b":1},"a":2}',
  ]) {
    await assert.rejects(parseProjectJson(bytes(text), anything), kind("duplicate_key"), text);
  }
});

test("parseProjectJson accepts what has no repeated key", async () => {
  for (const text of [
    '{"a":{"a":{"a":1}},"b":[{"a":1},{"a":2}]}',
    '["a","a",{"a":"a","b":"a"}]',
    '{"a":1,"A":2,"a ":3,"\\\\u0061":4}',
    '{"{":"}","}":"{",":":",","\\"":"\\":{","/*":"//"}',
    '{"constructor":-1.5e+3,"toString":null,"hasOwnProperty":true,"\\ud800":false}',
    ' \t\r\n{ "\u2028" : "\u2029" } \n',
    '"a"',
    "-0",
  ]) {
    assert.deepEqual(await parseProjectJson(bytes(text), anything), JSON.parse(text), text);
  }
});

test("parseProjectJson keeps the other checks", async () => {
  await assert.rejects(parseProjectJson(bytes("{}//"), anything), kind("syntax"));
  await assert.rejects(parseProjectJson(bytes("{}"), { maxBytes: 1, validate: () => null }), kind("too_large"));
  await assert.rejects(parseProjectJson(bytes("{}"), { maxBytes: 9, validate: () => "no" }), kind("schema"));
});

test("only parseProjectJson loads the TypeScript package", () => {
  const script = `
    import { registerHooks } from "node:module";
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === "typescript" || specifier.startsWith("typescript/")) throw new Error("typescript was loaded");
      return next(specifier, context);
    } });
    const { parseJson, parseProjectJson } = await import(${JSON.stringify(new URL("../../src/json.ts", import.meta.url).href)});
    const options = { maxBytes: 13, validate: () => null };
    const bytes = new TextEncoder().encode("{}");
    parseJson(bytes, options);
    process.stdout.write("parsed;");
    // The package names the key that is written twice, and is loaded only for that.
    await parseProjectJson(bytes, options);
    process.stdout.write("parsed;");
    await parseProjectJson(new TextEncoder().encode('{"a":1,"a":2}'), options).catch((error) => process.stdout.write(error.message));
  `;
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
  assert.equal(output, "parsed;parsed;typescript was loaded");
});

test("loadSchema refuses unknown fields and names them", () => {
  const validate = loadSchema("toolchain");
  const lock = JSON.parse(readFileSync(new URL("../../toolchain.lock.json", import.meta.url), "utf8"));
  assert.equal(validate(lock), null);
  assert.match(validate({ ...lock, extra: 1 })!, /additional properties.*extra/);
  assert.match(validate(1)!, /must be object/);
});

test("loadSchema works from dist as from src", () => {
  const root = new URL("../../", import.meta.url);
  const copy = mkdtempSync(join(tmpdir(), "viper-ts-json-"));
  try {
    mkdirSync(join(copy, "dist"));
    cpSync(new URL("schemas", root), join(copy, "schemas"), { recursive: true });
    cpSync(new URL("src/json.ts", root), join(copy, "dist", "json.ts"));
    symlinkSync(fileURLToPath(new URL("node_modules", root)), join(copy, "node_modules"));
    writeFileSync(join(copy, "package.json"), '{"type":"module"}');
    const script = `
      const { loadSchema } = await import(${JSON.stringify(pathToFileURL(join(copy, "dist", "json.ts")).href)});
      process.stdout.write(loadSchema("toolchain")(1));
    `;
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8" });
    assert.match(output, /must be object/);
  } finally {
    rmSync(copy, { recursive: true });
  }
});

test("stableStringify sorts keys at every depth and writes no spaces", () => {
  assert.equal(
    stableStringify({ b: [2, { z: null, a: "x y" }], a: true, "10": 1, "2": 2, c: undefined }),
    '{"10":1,"2":2,"a":true,"b":[2,{"a":"x y","z":null}]}',
  );
  assert.equal(stableStringify(JSON.parse('{"__proto__":1}')), '{"__proto__":1}');
  assert.equal(stableStringify([undefined, "\n"]), '[null,"\\n"]');
});

// A signal is handled from the event loop, and reading a file of a bundle can take seconds.
test("parseProjectJson lets the event loop turn while it looks for duplicate keys and before the check", async () => {
  const bytes = Buffer.from(`{${Array.from({ length: 250_000 }, (_, i) => `"k${i}":0`).join(",")}}`);
  // The first call loads the scanner.
  await parseProjectJson(Buffer.from("{}"), { maxBytes: 2, validate: () => null });
  let turns = 0;
  let next: NodeJS.Immediate;
  const count = () => { turns++; next = setImmediate(count); };
  next = setImmediate(count);
  let before = 0;
  await parseProjectJson(bytes, { maxBytes: bytes.length, validate: () => { before = turns; return null; } });
  clearImmediate(next);
  assert.ok(before >= 3, `${before} turns`);
});

test("the values of a text are counted outside its strings only", () => {
  const text = '{"a,[{":"\\\\","b":["\\"{,:",{},[]],"c":-1.5e3}';
  assert.deepEqual(structureOf(Buffer.from(text)), { marks: 11, keys: 3 });
  assert.equal(JSON.parse(text).b[0], '"{,:');
});
