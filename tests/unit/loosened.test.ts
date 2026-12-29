// Refusals that were too loose: a directive that hides type errors and was not seen, a built-in replaced through
// a computed key, a target named `then`; and one that was too strict: a call statement in brackets.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { API } from "typescript/async";
import { hidingDirectiveInSource } from "../../src/frontend/precheck.ts";
import { run, setup, standIn, type Target } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const MODULE = { "package.json": JSON.stringify({ type: "module" }) };

async function judged(t: Parameters<typeof setup>[0], files: Record<string, string>, targets: Target[]) {
  const s = setup(t, { files: { ...MODULE, ...files }, targets });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  return { output, found: receipt!.targets.map(({ target, status, reasonCode, diagnostics }) =>
    [target.symbol, status, reasonCode, diagnostics[0]?.message ?? null]) };
}

// What stands before the directive.
const BEFORE: Record<string, string> = {
  plain: "const a = 1;",
  after_bracket: "export function g(s: string) { if (s) /`/.test(s); }",
  after_brace: "export function g(s: string) { { } /`/.test(s); }",
  comment_start: "export function g(s: string) { if (s) /[/*]/.test(s); }",
  after_square: "const y = [1][0]! / 2; const z = `/`;",
  after_return: "export function g(s: string) { return /`/.test(s); }",
  after_name: "declare const x: number;\nconst y = x / 2; const z = `/`;",
  after_non_null: "declare const x: number;\nconst y = x! / 2;",
  in_template: "const s = `a${'b'}c`;",
};

describe("loosened", { concurrency: 4 }, () => {

test("a directive is seen behind every regular expression, division and template", LIMIT, async (t) => {
  const names = Object.keys(BEFORE);
  const files = Object.fromEntries(names.map((name) =>
    [`src/${name}.ts`, `${BEFORE[name]}\n// @ts-ignore\nconst n: number = 'text';\nexport function ${name}(): bigint { return 1n; }\n`]));
  files["src/trailing.ts"] = "declare const x: number;\nconst y = x! / 2; // @ts-ignore\nconst n: number = 'text';\nexport function trailing(): bigint { return 1n; }\n";
  files["src/nocheck.ts"] = "// @ts-nocheck\nexport function nocheck(): bigint { return 1n; }\n";
  files["src/expected.ts"] = "/*\n * @ts-expect-error */\nconst n: number = 'text';\nexport function expected(): bigint { return 1n; }\n";
  const targets = [...names, "trailing", "nocheck", "expected"].map((name) => ({ file: `src/${name}.ts`, symbol: name, ensures: [] }));
  const { found, output } = await judged(t, files, targets);
  assert.deepEqual(found.map(([name, , , message]) => [name, /hides type errors with @ts-/.test(String(message))]),
    targets.map(({ symbol }) => [symbol, true]), JSON.stringify(found));
});

// No target can be in a .tsx file, so the text of one is judged as the compiler parses it.
test("a directive is seen behind a backtick in JSX text and in a JSX comment", LIMIT, async () => {
  const api = new API({ cwd: import.meta.dirname });
  try {
    const found: boolean[] = [];
    for (const text of [
      "const e = <p>`</p>;\n// @ts-ignore\nconst n: number = 'text';\n",
      "const e = <p>{/* @ts-ignore */}</p>;\n",
      'const e = <p title="// @ts-ignore">// @ts-ignore</p>;\n',
    ]) {
      const lease = await api.createSourceFile("/virtual/a.tsx", text);
      found.push(hidingDirectiveInSource(lease.sourceFile) !== undefined);
      await lease.dispose();
    }
    assert.deepEqual(found, [true, true, false]);
  } finally {
    await api.close();
  }
});

test("the name of a directive inside a string, a template or a regular expression hides nothing", LIMIT, async (t) => {
  const source = "const a = '// @ts-ignore';\nconst b = `x ${a} // @ts-ignore`;\nconst c = /\\/\\/ @ts-ignore/;\nconst d = /[/*] @ts-nocheck/;\n" +
    "export function f(): bigint { return 1n; }\n";
  const { found } = await judged(t, { "src/f.ts": source }, [{ file: "src/f.ts", symbol: "f", ensures: [] }]);
  assert.deepEqual(found, [["f", "PROVED", null, null]]);
});

const IS = "export function f(x: number): boolean { return Object.is(x, x); }\n";
const WRITTEN: Record<string, string> = {
  a_const_key: "const k = 'constructor';\n({} as any)[k].is = () => false;",
  a_let_key: "let k = 'constructor';\n({} as any)[k].is = () => false;",
  a_joined_key: "({} as any)['construc' + 'tor'].is = () => false;",
  a_template_key: "const t = 'tor';\n({} as any)[`construc${t}`].is = () => false;",
  a_parameter_key: "export function g(k: string) { ({} as any)[k].is = () => false; }",
  a_computed_member: "export function g(k: string, m: string) { ({} as any)[k][m] = () => false; }",
  through_a_variable: "export function g(k: string) { const o = ({} as any)[k]; o.is = () => false; }",
  through_a_later_assignment: "export function g(k: string) { let o: any; o = ({} as any)[k]; o.is = () => false; }",
  through_a_pattern: "export function g(k: string) { const { is: a, ...o } = ({} as any)[k]; o.x.is = () => false; }",
  Reflect_set: "export function g(k: string) { Reflect.set(({} as any)[k], 'is', () => false); }",
  Object_assign: "export function g(k: string) { Object.assign(({} as any)[k], { is: () => false }); }",
  Object_defineProperty: "export function g(k: string) { Object.defineProperty(({} as any)[k], 'is', { value: () => false }); }",
  passed_on: "declare function change(o: unknown): void;\nexport function g(k: string) { change(({} as any)[k]); }",
  deleted: "export function g(k: string) { delete ({} as any)[k].is; }",
};

for (const [name, other] of Object.entries(WRITTEN)) {
  test(`a write through a computed key can change Object: ${name}`, LIMIT, async (t) => {
    const { found } = await judged(t, { "src/f.ts": IS, "src/other.ts": `${other}\nexport {};\n` }, [{ file: "src/f.ts", symbol: "f", ensures: [] }]);
    assert.deepEqual(found.map(([, , code]) => code), ["BUILTIN_MAY_CHANGE"], JSON.stringify(found));
  });
}

const UNFOLLOWED: Record<string, string> = {
  an_object_member: "const k = 'constructor';\nconst held = { o: ({} as any)[k] };\nheld.o.is = () => false;",
  an_assigned_member: "export function g(k: string, h: any) { h.o = ({} as any)[k]; }",
  an_array: "const k = 'constructor';\nconst held = [({} as any)[k]];\nheld[0].is = () => false;",
  a_return: "function get(k: string): any { return ({} as any)[k]; }\nget('constructor').is = () => false;",
  an_arrow: "const get = (k: string): any => ({} as any)[k];\nget('constructor').is = () => false;",
  a_typed_parameter: "declare function change(o: { is: unknown }): void;\nexport function g(k: string) { change(({} as any)[k] as { is: unknown }); }",
  an_exported_const: "const k = 'constructor';\nexport const held = ({} as any)[k];",
  a_method_of_it: "const k = 'constructor';\nexport function g() { const o = ({} as any)[k].valueOf(); return o; }",
  Reflect_under_another_name: "const { get } = Reflect;\nget({}, 'constructor');",
  a_cast_key: "export function g(k: string) { return ({} as any)[k as 'x']; }",
  a_helper_of_the_compiler: "var __assign = (this && this.__assign) || function (k) { ({})[k].is = () => false; };",
};

for (const [name, other] of Object.entries(UNFOLLOWED)) {
  test(`a value of a computed key that is not followed marks the proof: ${name}`, LIMIT, async (t) => {
    const file: Record<string, string> = name === "a_helper_of_the_compiler" ? { "dist/other.cjs": other } : { "src/other.ts": `${other}\nexport {};\n` };
    const s = setup(t, { files: { ...MODULE, "src/f.ts": IS, ...file },
      targets: [{ file: "src/f.ts", symbol: "f", ensures: [] }] });
    const { output } = await run({ ...s.options, runner: standIn() });
    const [found] = output.targets;
    assert.ok(found!.status !== "PROVED" || found!.caveats?.some(({ code }) => code === "KEY_NOT_FOLLOWED"), JSON.stringify(output));
    assert.ok(found!.status === "PROVED" || found!.reasonCode === "BUILTIN_MAY_CHANGE", JSON.stringify(output));
  });
}

test("a value of a computed key that is only computed with marks nothing", LIMIT, async (t) => {
  const other = `export function g(a: bigint[], r: Record<string, number>, k: string) {
  let total = 0;
  total += r[k]!;
  if (r[k]! > 1) total++;
  return \`\${r[k]}\` + (total + a[0]!.toString());
}
`;
  const s = setup(t, { files: { ...MODULE, "src/f.ts": IS, "src/other.ts": other }, targets: [{ file: "src/f.ts", symbol: "f", ensures: [] }] });
  const { output } = await run({ ...s.options, runner: standIn() });
  assert.deepEqual([output.targets[0]!.status, output.targets[0]!.caveats], ["PROVED", undefined], JSON.stringify(output));
});

test("ordinary writes to own arrays and records change no built-in", LIMIT, async (t) => {
  const other = `export function g(a: bigint[], i: number, r: Record<string, { count: number }>, k: string, m: Map<string, number>) {
  a[i] = 1n;
  a[i + 1] = a[i]!;
  const rows = [[1]];
  rows[i]![0] = 2;
  r[k] = { count: 1 };
  r[k]!.count++;
  r[k]!.count = 2;
  const row = r[k]!;
  row.count += 1;
  const own: { first: { n: number }; second: { n: number } } = { first: { n: 1 }, second: { n: 2 } };
  const which: 'first' | 'second' = i > 0 ? 'first' : 'second';
  own[which].n = 3;
  const text: string = r[k]!.count.toString() + m.get(k);
  return text;
}
`;
  const { found } = await judged(t, { "src/f.ts": IS, "src/other.ts": other }, [{ file: "src/f.ts", symbol: "f", ensures: [] }]);
  assert.deepEqual(found, [["f", "PROVED", null, null]]);
});

test("a target named then is refused: an awaiting importer calls it", LIMIT, async (t) => {
  const { found } = await judged(t, { "src/f.ts": "export function then(): bigint { return 1n; }\n" },
    [{ file: "src/f.ts", symbol: "then", ensures: [] }]);
  assert.match(String(found[0]![3]), /exports then/, JSON.stringify(found));
});

test("a call statement in brackets is a call", LIMIT, async (t) => {
  const source = "export function helper(x: number): number { return x; }\n" +
    "export function f(x: number): number { (helper(x)); ((Number.isNaN(x))); return x; }\n";
  const { found } = await judged(t, { "src/f.ts": source },
    [{ file: "src/f.ts", symbol: "helper", ensures: [] }, { file: "src/f.ts", symbol: "f", ensures: [] }]);
  assert.deepEqual(found.map(([, status]) => status), ["PROVED", "PROVED"], JSON.stringify(found));
});

});
