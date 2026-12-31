// A property read by a name that only the run knows can hand out code. In the searched files such a read is not
// refused and not passed over: the claim lists its place, and the proof is marked. Only a key that is a number by
// how it is made reads no name. What names the dangerous thing itself is refused.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { validateReceipt } from "../../src/evidence/receipt.ts";
import { loadSchema } from "../../src/json.ts";
import { run, setup, standIn } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const schema = loadSchema("receipt", "toolchain-used");
const B = "export function twice(x: bigint): bigint { return x + x; }\n";
const F = 'import { twice } from "./b.js";\nexport function f(): bigint { return twice(2n); }\n';
const TEXT = "a property read by a run-time name does not hand out code that changes the proved function: ";

async function verdict(t: TestContext, other: string, symbol = "f", file = "w/other.ts") {
  const s = setup(t, {
    files: { "package.json": '{"type":"commonjs"}', "tsconfig.json": JSON.stringify({ compilerOptions: { strict: true, outDir: "dist", rootDir: "src" }, files: ["src/b.ts", "src/f.ts", "src/m.ts"] }),
      "src/b.ts": B, "src/f.ts": F, "src/m.ts": "export function size(x: number): number { return Math.abs(x); }\n", [file]: other },
    targets: [{ file: "src/b.ts", symbol: "twice", ensures: [] }, symbol === "f" ? { file: "src/f.ts", symbol: "f", ensures: [] } : { file: "src/m.ts", symbol, ensures: [] }],
  });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  assert.equal(validateReceipt(receipt), null);
  assert.equal(schema(JSON.parse(JSON.stringify(receipt))), null);
  const target = receipt!.targets[1]!;
  // A receipt that leaves out the mark is not accepted.
  if (target.caveats?.some(({ code }) => code === "COMPUTED_READS_ASSUMED" || code === "BUILTIN_TAKEN_ASSUMED")) {
    const { caveats: _, ...stripped } = target;
    assert.match(String(validateReceipt({ ...receipt, targets: [receipt!.targets[0], stripped] })), /mark of the (computed reads|built-ins)/);
  }
  const { status, reasonCode, caveats } = output.targets[1]!;
  const places = (target.claim?.assumptions ?? []).filter(({ id }) => id === "outside-computed-reads").map(({ text }) => {
    assert.ok(text.startsWith(TEXT), text);
    return text.slice(TEXT.length);
  });
  const entries = (target.claim?.assumptions ?? []).filter(({ id }) => id === "outside-taken-builtins").map(({ text }) => text);
  return { result: [status, reasonCode], places, entries, marks: (caveats ?? []).map(({ code, places }) => `${code} ${places}`) };
}

const PROVED = ["PROVED", null];
const HEAD = "declare const o: any, k: any, s: string, n: number, take: (x: any) => void;\n";

// Each is one line after the head: the place is line 2.
const LISTED: Record<string, string> = {
  any_receiver: "take(o[k]);",
  a_receiver_of_a_type_without_functions: "export const get = (o: { a?: number }, key: string) => (o as any)[key];",
  a_record: "export const get = (o: Record<string, any>, key: string) => o[key];",
  a_result_typed_text: "export const get = (o: Record<string, string>, key: string) => o[key];",
  a_key_typed_number: "take(o[n]);",
  a_key_typed_as_a_literal: "declare const l: 'a' | 'b'; take(o[l]);",
  a_key_typed_symbol: "declare const y: symbol; take(o[y]);",
  a_symbol: "take(o[Symbol.iterator]);",
  a_key_returned: "declare const name: () => 'x'; take(o[name()]);",
  a_constant_without_a_prototype: "const c = Object.create(null); take(c[k]);",
  an_object_literal: "const c = { __proto__: o }; take((c as any)[k]);",
  a_guard: "if (Object.hasOwn(o, s)) take(o[s]);",
  a_call_of_the_read: "o[k]();",
  a_new_of_the_read: "new o[k]();",
  a_tagged_read: "o[k]`x`;",
  a_tag_that_gets_the_read: "take`${o[k]}`;",
  a_logical_assignment: "take(o[k] ||= 1);",
  an_optional_read: "take(o?.[k]);",
  a_pattern: "const { [s]: c } = o; take(c);",
  a_parameter_pattern: "export const get = ({ [s]: c }: any) => c;",
  an_assignment_pattern: "let c; ({ [s]: c } = o);",
  a_nested_assignment_pattern: "let c; [{ [s]: c }] = o;",
  a_loop_pattern: "let c; for ({ [s]: c } of o) take(c);",
  reflect_get: "take(Reflect.get(o, s));",
  reflect_taken_apart: "const { get } = Reflect; take(get(o, s));",
  reflect_under_another_name: "const R = Reflect; take(R.get(o, s));",
  reflect_from_the_global_object: "take(globalThis.Reflect.get(o, s));",
  a_descriptor: "take(Object.getOwnPropertyDescriptor(o, s));",
  descriptors: "take(Object.getOwnPropertyDescriptors(o));",
  a_prototype_asked_for: "take(Object.getPrototypeOf(o));",
  the_member_taken_apart: "const { getPrototypeOf } = Object; take(getPrototypeOf(o));",
  a_getter_looked_up: "take(o.__lookupGetter__(s));",
  a_counter_given_by_a_pattern: "let i = 0; ({ i } = o); take(o[i]);",
  an_exported_counter: "export let i = 0; take(o[i]);",
  a_counter_that_is_added_to: "let i = 0; i += s; take(o[i]);",
  text_joined: "take(o[1 + s]);",
};
for (const [name, line] of Object.entries(LISTED)) {
  test(`a read by a run-time name is listed: ${name}`, LIMIT, async (t) => {
    const { result, places, marks } = await verdict(t, `${HEAD}${line}\nexport {};\n`);
    assert.deepEqual(result, PROVED);
    const taken = name === "reflect_taken_apart" || name === "reflect_under_another_name" || name === "the_member_taken_apart";
    assert.deepEqual(places, taken ? [] : ["w/other.ts:2"]);
    assert.deepEqual(marks, [taken ? "BUILTIN_TAKEN_ASSUMED 1" : "COMPUTED_READS_ASSUMED 1"]);
  });
}

const FREE: Record<string, string> = {
  a_name_in_the_text: "take(o['a']); take(o.b); take(o[0]);",
  arithmetic: "take(o[n - 1]); take(o[-n]); take(o[1 + 2]);",
  a_counter: "for (let i = 0; i < n; i++) take(o[i]);",
  a_value_that_is_only_used: "if (o[k]) take(1); take(o[k] + 1); take(typeof o[k]); take(o[k] === 1); take(`${o[k]}`); delete o[k]; o[k] = 1;",
  a_prototype_that_is_only_compared: "take(Object.getPrototypeOf(o) === null);",
  an_object_that_is_built: "take({ [s]: 1 });",
  a_compound_assignment: "let sum = 0; sum += o[k]; sum -= o[k]; take(sum);",
};
for (const [name, line] of Object.entries(FREE)) {
  test(`what hands nothing out by a run-time name is not listed: ${name}`, LIMIT, async (t) => {
    const { result, places, marks } = await verdict(t, `${HEAD}${line}\nexport {};\n`);
    assert.deepEqual(result, PROVED);
    assert.deepEqual(places, []);
    assert.deepEqual(marks, []);
  });
}

const DIRECT: Record<string, string> = {
  constructor_read: "take(o.constructor);",
  constructor_as_a_text: "take(o['constructor']);",
  proto_read: "take(o.__proto__);",
  constructor_in_a_pattern: "const { constructor: c } = o; take(c);",
  proto_in_a_pattern: "const { __proto__: c } = o; take(c);",
  constructor_in_an_assignment_pattern: "let c; ({ constructor: c } = o); take(c);",
  constructor_as_a_shorthand_assignment: "let constructor; ({ constructor } = o); take(constructor);",
  the_function_constructor: "take(Function);",
  eval_itself: "take(eval);",
};
for (const [name, line] of Object.entries(DIRECT)) {
  test(`what names the dangerous thing itself refuses: ${name}`, LIMIT, async (t) => {
    assert.equal((await verdict(t, `${HEAD}${line}\nexport {};\n`)).result[0], "UNSUPPORTED");
  });
}

test("a replaced Object.create refuses: its members are not written", LIMIT, async (t) => {
  const { result } = await verdict(t, "Object.create = () => (() => 0);\nconst o = Object.create(null);\nconst get = (k) => o[k];\nget(['construc', 'tor'].join(''));\n", "f", "w/other.cjs");
  assert.equal(result[0], "UNSUPPORTED");
});

// Where a built-in is taken as a value, no line says where it is used: an entry of its own kind says so.
const TAKEN: Record<string, [string, string]> = {
  reflect_held: ["const R = Reflect; take(R.get(o, s));", "Reflect"],
  reflect_given: ["take(Reflect);", "Reflect"],
  method_of_reflect_held: ["const g = Reflect.get; take(g(o, s));", "get"],
  method_of_reflect_bound: ["take(Reflect.get.bind(null));", "get"],
  method_of_object_held: ["const g = Object.getPrototypeOf; take(g(o));", "Object.getPrototypeOf"],
  method_of_object_taken_apart: ["const { getPrototypeOf } = Object; take(getPrototypeOf(o));", "getPrototypeOf"],
};
for (const [name, [line, taken]] of Object.entries(TAKEN)) {
  test(`a built-in taken as a value has an entry of its own: ${name}`, LIMIT, async (t) => {
    const { result, places, entries, marks } = await verdict(t, `${HEAD}${line}\nexport {};\n`);
    assert.deepEqual(result, PROVED);
    assert.ok(entries.length > 0 && entries.every((one) => one.startsWith(`${taken.replace(/^get$/, "Reflect.get")} is taken as a value here: every use of it, also in other files`)), JSON.stringify(entries));
    assert.ok(entries.some((one) => one.endsWith("w/other.ts:2")), JSON.stringify(entries));
    assert.ok(marks.some((mark) => mark.startsWith("BUILTIN_TAKEN_ASSUMED")), JSON.stringify([places, marks]));
  });
}

test("the receipt names every place, however many", LIMIT, async (t) => {
  const reads = Array.from({ length: 20 }, () => "take(o[k]);\n").join("");
  const { places, marks } = await verdict(t, `${HEAD}${reads}export {};\n`);
  assert.deepEqual(places, Array.from({ length: 20 }, (_, i) => `w/other.ts:${i + 2}`));
  assert.deepEqual(marks, ["COMPUTED_READS_ASSUMED 20"]);
});

test("the search for a built-in lists the places too", LIMIT, async (t) => {
  const { result, places } = await verdict(t, `${HEAD}export const at = (a: number[], i: number) => a[i];\n`, "size");
  assert.deepEqual(result, PROVED);
  assert.deepEqual(places, ["w/other.ts:2"]);
});

test("a local of the name Reflect or process elsewhere hides nothing", LIMIT, async (t) => {
  const { places } = await verdict(t, `${HEAD}take(Reflect.get(o, s));\nexport function a() { const Reflect = 1; return Reflect; }\n`);
  assert.deepEqual(places, ["w/other.ts:2"]);
  assert.equal((await verdict(t, `${HEAD}take({ process });\nexport function b(process: number) { return process; }\n`)).result[0], "UNSUPPORTED");
});
