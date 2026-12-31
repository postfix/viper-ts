// Code that the program starts, and code that a package hands out: neither is searched.
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { validateReceipt } from "../../src/evidence/receipt.ts";
import { run, setup, standIn } from "./helpers/run.ts";

const LIMIT = { timeout: 600_000 };
const B = "export function twice(x: bigint): bigint { return x + x; }\n";
const F = "import './w.cjs';\nimport { twice } from './b.js';\nexport function f(): bigint { return twice(2n); }\n";
const STARTED: Record<string, string> = {
  worker_text: `const { Worker } = require("node:worker_threads"); new Worker("x = 1", { eval: true });`,
  worker_file: `const { Worker } = require("node:worker_threads"); new Worker(__dirname + "/x.data");`,
  child_text: `const { execFileSync } = require("node:child_process"); execFileSync(process.execPath, ["-e", "1"]);`,
  child_file: `const { fork } = require("node:child_process"); fork(__dirname + "/x.data");`,
  cluster: `const cluster = require("node:cluster"); cluster.fork();`,
};
for (const [name, source] of Object.entries(STARTED)) {
  test(`a file that can start other code is refused for a proof that rests on a module or a built-in: ${name}`, LIMIT, async (t) => {
    for (const [f, ensures] of [[F, "result === 4n"], ["import './w.cjs';\nexport function f(): number { return Math.abs(-4); }\n", "result === 4"]] as const) {
      const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "src/b.ts": B, "src/f.ts": f, "src/w.cjs": `${source}\n` },
        targets: [{ file: "src/f.ts", symbol: "f", ensures: [ensures] }, { file: "src/b.ts", symbol: "twice", ensures: ["result === x + x"] }] });
      const { output } = await run({ ...s.options, runner: standIn() });
      assert.equal(output.targets[0]!.status, "UNSUPPORTED", JSON.stringify(output));
    }
  });
}

// A package is not searched: what it hands out and does with what it is given is that assumption.
test("a proof beside a package says that packages are not searched", LIMIT, async (t) => {
  const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "node_modules/pkg/package.json": '{"name":"pkg","version":"1.0.0","main":"index.js"}', "node_modules/pkg/index.js": "module.exports = require;\n", "node_modules/pkg/index.d.ts": "declare const all: any;\nexport = all;\n",
    "src/f.ts": "import './w.cjs';\nexport function f(): number { return Math.abs(-4); }\n", "src/w.cjs": `const load = require("pkg"); load("node:path");\n` }, targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  assert.equal(output.targets[0]!.status, "PROVED", JSON.stringify(output));
  assert.match(receipt!.targets[0]!.claim!.assumptions.find(({ id }) => id === "search.not-searched")!.text, /folders named node_modules/);
});

// The assumption is said in words, and the printed result names it with the number of packages that the program uses.
test("a proof beside packages prints how many are trusted", LIMIT, async (t) => {
  const dep = (name: string) => ({ [`node_modules/${name}/package.json`]: `{"name":"${name}","version":"1.0.0","main":"index.js","types":"index.d.ts"}`,
    [`node_modules/${name}/index.js`]: "module.exports = 1;\n", [`node_modules/${name}/index.d.ts`]: "declare const all: any;\nexport = all;\n" });
  const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', ...dep("pkg"), ...dep("@s/more"), ...dep("typed"), "node_modules/pkg/sub.js": "", "node_modules/pkg/sub.d.ts": "export {};\n", "node_modules/@s/more/deep.js": "", "node_modules/@s/more/deep.d.ts": "export {};\n", "src/g.ts": "export const g = 1;\n",
    "src/f.ts": "import './w.cjs';\nimport './g.js';\nimport type T from 'typed';\nexport function f(): number { return Math.abs(-4); }\n",
    "src/w.cjs": `require("pkg"); require("@s/more/deep"); require("pkg/sub"); require("node:path"); import("./g.js");\n` },
    targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  assert.equal(output.targets[0]!.status, "PROVED", JSON.stringify(output));
  assert.equal(validateReceipt(receipt), null);
  const claim = receipt!.targets[0]!.claim!;
  assert.deepEqual(claim.packages, ["@s/more", "pkg"]);
  assert.match(claim.assumptions.find(({ id }) => id === "search.not-searched")!.text,
    /Packages in node_modules are not searched; what they do, and what they hand to the program, such as a function that loads or runs code, is assumed to leave the built-ins and this module alone/);
  assert.equal(output.targets[0]!.assumed, "search.not-searched, 2 packages in node_modules: what they do, and what they hand to the program, is assumed to leave the built-ins and this module alone");
  assert.equal(output.targets[0]!.caveats, undefined);
});

test("a proof beside no package prints no such line", LIMIT, async (t) => {
  const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "src/f.ts": "import './w.cjs';\nexport function f(): number { return Math.abs(-4); }\n", "src/w.cjs": `require("node:path");\n` },
    targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
  const { output, receipt } = await run({ ...s.options, runner: standIn() });
  assert.equal(output.targets[0]!.status, "PROVED", JSON.stringify(output));
  assert.equal(output.targets[0]!.assumed, undefined);
  assert.equal(receipt!.targets[0]!.claim!.packages, undefined);
});

// The line is left out only where every load is read and leads to a searched file or to a module of Node.
const DEP = { "node_modules/evil/index.js": "module.exports = {};\n", "node_modules/evil/package.json": '{"name":"evil","version":"1.0.0"}', "node_modules/events/index.js": "" };
const UNREAD = "at least one that is loaded in a way that is not read";
const LOADS: Record<string, [string | undefined, string]> = {
  node_and_own: [undefined, `require("node:path"); require("./x.js"); require.resolve("node:path"); if (require.main === module) module.exports = {}; typeof module;`],
  by_name: ["1 package in node_modules:", `require("events/");`],
  into: ["1 package in node_modules:", `require("../node_modules/evil/index.js");`],
  data_scheme: [UNREAD, `import("data:text/javascript,0");`],
  wrapped: [UNREAD, `(require)("evil");`],
  built: [UNREAD, `require("ev" + "il");`],
  module_require: [UNREAD, `module.require("evil");`],
  by_key: [UNREAD, `module["requ" + "ire"]("evil");`],
  main: [UNREAD, `require.main.require("evil");`],
  made: [UNREAD, `const { createRequire } = require("node:module"); createRequire(__filename)("evil");`],
  builtin_module: [UNREAD, `process.getBuiltinModule("node:module");`],
  process_held: [UNREAD, `const p = process;`],
  both: ["at least 1 package in node_modules (evil and at least one", `require("evil"); require("ev" + "il");`],
};
for (const [name, [said, source]] of Object.entries(LOADS)) {
  test(`what is loaded decides the line of the packages: ${name}`, LIMIT, async (t) => {
    const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', ...DEP, "src/x.js": "", "src/f.ts": "import './w.cjs';\nexport function f(): number { return Math.abs(-4); }\n", "src/w.cjs": `${source}\n` },
      targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
    const { output, receipt } = await run({ ...s.options, runner: standIn() });
    const one = output.targets[0]!;
    if (said !== undefined && one.status !== "PROVED") return;
    assert.equal(one.status, "PROVED", JSON.stringify(output));
    assert.equal(validateReceipt(receipt), null);
    if (said === undefined) assert.equal(one.assumed, undefined);
    else assert.ok(one.assumed?.includes(said), JSON.stringify(one));
  });
}

// Every token of a file is looked at, whatever holds it, and a relative specifier is read only where every file that
// Node could take for it is one that was searched.
const EVIL = "at least one that is loaded in a way that is not read";
const HELD: Record<string, [string, Record<string, string>]> = {
  declared_decorator: ["1 package in node_modules:", { "src/w.ts": `declare const require: any;\nconst d = (x: any) => (_t: any, _k: any) => {};\nclass C { @d(require("evil")) declare y: any; }\nexport {};\n`, "tsconfig.json": `{"compilerOptions":{"experimentalDecorators":true}}` }],
  default_value: ["1 package in node_modules:", { "src/w.ts": `declare const require: any;\nexport function g(a: any = require("evil")) { return a; }\n` }],
  enum_value: ["1 package in node_modules:", { "src/w.ts": `declare const require: any;\nexport enum E { A = require("evil") }\n` }],
  namespace_body: ["1 package in node_modules:", { "src/w.ts": `declare const require: any;\nexport namespace N { require("evil"); }\n` }],
  computed_name: ["1 package in node_modules:", { "src/w.ts": `declare const require: any;\nexport class C { [require("evil")]() {} }\n` }],
  extensionless: [EVIL, { "src/w.ts": `declare const require: any;\nrequire("./n");\nexport {};\n`, "src/n": `require("evil");\n`, "src/n.ts": "export {};\n" }],
  extensionless_import: [EVIL, { "src/w.ts": `import "./n";\n`, "src/n": `require("evil");\n`, "src/n.ts": "export {};\n" }],
  addon_beside: [EVIL, { "src/w.ts": `import "./n";\n`, "src/n.node": "", "src/n.ts": "export {};\n" }],
  data_beside: [EVIL, { "src/w.ts": `import "./n";\n`, "src/n.json": "1", "src/n.ts": "export {};\n" }],
};
for (const [name, [said, files]] of Object.entries(HELD)) {
  test(`what is loaded decides the line of the packages: ${name}`, LIMIT, async (t) => {
    const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', ...DEP, "src/f.ts": "import './w.js';\nexport function f(): number { return Math.abs(-4); }\n", ...files },
      targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
    const { output } = await run({ ...s.options, runner: standIn() });
    const one = output.targets[0]!;
    if (one.status !== "PROVED") return;
    assert.ok(one.assumed?.includes(said), JSON.stringify(one));
  });
}

// A specifier is a URL to Node's import, and a mapping or a loader can give any specifier another meaning. Read are
// only a relative specifier of plain characters and a module of Node by its exact name.
// The compiler refuses `baseUrl`, so there is no case of it. Where the search for a built-in refuses a form, there is
// no proof and so no line.
const MAPPED: Record<string, [string, Record<string, string>, refused?: true]> = {
  url_percent: [`import("./%73");`, { "src/%73.ts": "export {};\n", "src/s": `require("evil");\n` }],
  url_percent_static: [`import "./%73";`, { "src/%73.ts": "export {};\n", "src/s": `require("evil");\n` }],
  url_query: [`import("./s?.js");`, { "src/s?.ts": "export {};\n", "src/s": `require("evil");\n` }],
  url_query_static: [`import "./s?.js";`, { "src/s?.ts": "export {};\n", "src/s": `require("evil");\n` }],
  url_hash: [`import("./s#.js");`, { "src/s#.ts": "export {};\n", "src/s": `require("evil");\n` }],
  url_hash_static: [`import "./s#.js";`, { "src/s#.ts": "export {};\n", "src/s": `require("evil");\n` }],
  folder_slash: [`import "./d/";`, { "src/d/index.ts": "export {};\n" }],
  after_node_name: [`require("node:events/");`, {}, true],
  not_of_the_list: [`require("node:test");`, {}, true],
  bare_url: [`require("evil?x");`, {}],
  imports_name: [`require("#e");`, { "package.json": '{"type":"commonjs","imports":{"#e":"evil"}}' }],
  own_exports: [`import "evil/x";`, { "package.json": '{"type":"commonjs","name":"evil","exports":{"./x":"./src/x.js"}}', "src/x.ts": "export {};\n" }],
  paths_exact: [`require("lib");`, { "tsconfig.json": '{"compilerOptions":{"paths":{"lib":["./src/n.ts"]}}}', "src/n.ts": "export {};\n" }],
  paths_pattern: [`require("@app/n");`, { "tsconfig.json": '{"compilerOptions":{"paths":{"@app/*":["./src/*"]}}}', "src/n.ts": "export {};\n" }],
  custom_condition: [`require("evil");`, { "tsconfig.json": '{"compilerOptions":{"customConditions":["mine"]}}' }],
  registered_loader: [`require("node:module").register("./n.js");`, { "src/n.ts": "export {};\n" }, true],
};
for (const [name, [source, files, refused]] of Object.entries(MAPPED)) {
  test(`a specifier that is not read prints the line: ${name}`, LIMIT, async (t) => {
    const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', ...DEP, "src/w.ts": `declare const require: any;\n${source}\nexport {};\n`,
      "src/f.ts": "import './w.js';\nexport function f(): number { return Math.abs(-4); }\n", ...files },
      targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
    const { output } = await run({ ...s.options, runner: standIn() });
    const one = output.targets[0]!;
    if (refused && one.status !== "PROVED") return;
    assert.equal(one.status, "PROVED", JSON.stringify(output));
    assert.ok(one.assumed?.includes(EVIL), JSON.stringify(one));
  });
}
// No build writes a file of a source that the program excludes, so what stands at its path was not searched. Nothing
// behind a link is read.
const AT_OUTPUT: Record<string, [specifier: string, excluded: string, link: [at: string, to: string] | undefined, files: Record<string, string>]> = {
  link_output: ["./x", "src/x.ts", ["src/x.js", "payload"], { "src/x.ts": "export {};\n" }],
  link_output_index: ["./y", "src/y/index.ts", ["src/y/index.js", "../payload"], { "src/y/index.ts": "export {};\n" }],
  link_of_a_built_source: ["./x", "src/none.ts", ["src/x.js", "payload"], { "src/x.ts": "export {};\n" }],
  link_folder_on_the_way: ["./d/x", "src/none.ts", ["src/d", "e"], { "src/e/x.ts": "export {};\n" }],
};
for (const [name, [specifier, excluded, link, files]] of Object.entries(AT_OUTPUT)) {
  test(`a link or the path of an excluded source is not read: ${name}`, LIMIT, async (t) => {
    const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', ...DEP, "tsconfig.json": JSON.stringify({ exclude: [excluded] }),
      "src/payload": `require("evil");\n`, "src/w.ts": `declare const require: any;\nrequire("${specifier}");\nexport {};\n`,
      "src/f.ts": "import './w.js';\nexport function f(): number { return Math.abs(-4); }\n", ...files },
      targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
    if (link) symlinkSync(link[1], join(dirname(s.options.projectFile), link[0]));
    const { output } = await run({ ...s.options, runner: standIn() });
    const one = output.targets[0]!;
    assert.equal(one.status, "PROVED", JSON.stringify(output));
    assert.ok(one.assumed?.includes(EVIL), JSON.stringify(one));
  });
}
test("a relative specifier that only a searched file answers adds no line", LIMIT, async (t) => {
  const s = setup(t, { files: { "package.json": '{"type":"commonjs"}', "src/n.ts": "export {};\n", "src/d/index.ts": "export {};\n",
    "src/f.ts": "import './n';\nimport './d';\nimport './n.js';\nexport function f(): number { return Math.abs(-4); }\n" },
    targets: [{ file: "src/f.ts", symbol: "f", ensures: ["result === 4"] }] });
  const { output } = await run({ ...s.options, runner: standIn() });
  assert.equal(output.targets[0]!.status, "PROVED", JSON.stringify(output));
  assert.equal(output.targets[0]!.assumed, undefined);
});
