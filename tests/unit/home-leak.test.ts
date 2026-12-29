// A bundle, a report and the output are made to be passed on: none of them says where the home folder is, and so
// not the name of its user. The one exception is `absoluteBase` of links.json, which `reproduce` needs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test, type TestContext } from "node:test";
import { report } from "../../src/report.ts";
import { withoutHome } from "../../src/verify.ts";
import { run, setup, standIn } from "./helpers/run.ts";

const USER = "zqxinvented";
const HOME = `/home/${USER}`;
const REPOSITORY = fileURLToPath(new URL("../../", import.meta.url));

test("every path below the home folder is written from ~, whatever stands before it", () => {
  const path = `${HOME}/p/a.ts`;
  const before = ["", " ", "=", ":", ",", ";", "'", "\"", "`", "(", "[", "{", "<", "|", "&", "?", "#", "@", "\n", "\t",
    "“", "-I", "-L", "-isystem", "--dir=", "file://", "file:", "jar:file:", "//", "path=/usr/lib:"];
  for (const lead of before) {
    const said = withoutHome(`see ${lead}${path} here`, HOME);
    assert.ok(!said.includes(USER), `${JSON.stringify(lead)}: ${said}`);
    assert.ok(said.endsWith("~/p/a.ts here"), `${JSON.stringify(lead)}: ${said}`);
  }
  for (const after of ["", "/x", ":3:4", ",", ")", "]", "'", ".", ". Next", "?", "#L1", "|", "=1", "&"]) {
    assert.equal(withoutHome(`at ${HOME}${after}`, HOME), `at ~${after}`);
  }
  // Another folder: the home path is only a part of its name or of a longer path.
  for (const other of [`/mnt${HOME}/a.ts`, `at ./sub${HOME}/a`, `x${HOME}`, `${HOME}2/a`, `${HOME}.bak/a`, `${HOME}-old`, `${HOME}_1`]) {
    assert.equal(withoutHome(other, HOME), other);
  }
  // A folder name that a URL writes in other characters.
  assert.equal(withoutHome(`at ${pathToFileURL("/home/zq é/p/a.ts").href}`, "/home/zq é"), "at file://~/p/a.ts");
});

// What a program such as Java or Z3 could write, with `home` as the home folder.
const said = (home: string) => `cannot load -I${home}/include -L${home}/lib file://${home}/x.jar jar:file:${home}/y.jar!/a `
  + `[${home}/z] path=/usr/lib:${home}/bin,${home} "${home}/q" at ${home}`;

function files(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(folder, entry.name)) : [join(folder, entry.name)]);
}

async function leaks(t: TestContext, where: { linked?: boolean; outside?: boolean }) {
  const s = setup(t, {
    files: { "src/f.ts": "export function f(x: bigint): bigint { return x; }\nexport function g(x: bigint): bigint { return x; }\n" },
    targets: [{ ensures: ["result === x"] }, { symbol: "g", ensures: ["result === x"] }],
  });
  // The home folder of the run holds the project, or not. With a link, its programs name the folder behind it.
  const real = where.outside ? s.at(`elsewhere/${USER}`) : s.dir;
  if (where.outside) mkdirSync(real, { recursive: true });
  let home = real;
  if (where.linked) {
    mkdirSync(s.at("links"));
    home = s.at(`links/${USER}`);
    symlinkSync(real, home);
  }
  const shown = [home, real].map(said).join(" ");
  const answer = standIn((program) => (program.includes("method m_g") || /method \w*_g\b/.test(program)
    ? { outcome: "internal_error" } : {}));
  const { output, receipt } = await run({
    ...s.options,
    host: { HOME: home },
    runner: async (input) => {
      const ran = await answer(input);
      const result = ran.result && { ...ran.result, siliconVersion: shown };
      return {
        ...ran, log: Buffer.from(shown), failure: ran.failure && shown,
        result, resultBytes: result && Buffer.from(JSON.stringify(result)),
      };
    },
  });
  assert.ok(receipt, JSON.stringify(output));
  const names = [home, real, ...(where.outside ? [] : [s.dir])];
  const holds = (text: string) => names.some((name) => text.includes(name)) || (where.outside || where.linked ? text.includes(`/${USER}`) : false);
  for (const path of files(s.options.out)) {
    let text = readFileSync(path, "utf8");
    if (path.endsWith("links.json")) text = JSON.stringify({ ...JSON.parse(text), absoluteBase: undefined });
    assert.ok(!holds(text), `${path.slice(s.options.out.length)}: ${text.slice(0, 600)}`);
  }
  // Not `receipt`, which is the file that the caller asked for, to be opened.
  assert.ok(!holds(JSON.stringify({ ...output, receipt: undefined })), JSON.stringify(output));
  const written = await report({ bundle: s.options.out, out: s.at("report.json"), lockPath: s.options.lockPath, host: { HOME: home }, configPath: s.options.configPath! });
  assert.equal(written.output.status, "WRITTEN", JSON.stringify(written.output));
  assert.ok(!holds(readFileSync(s.at("report.json"), "utf8")));
  // An error names what the user asked for.
  const again = await report({ bundle: s.options.out, out: s.at("report.json"), lockPath: s.options.lockPath, host: { HOME: home }, configPath: s.options.configPath! });
  if (home === s.dir) assert.ok(!holds(JSON.stringify(again.output)), JSON.stringify(again.output));
}

const LIMIT = { timeout: 600_000 };

test("no byte of a bundle names the home folder", LIMIT, (t) => leaks(t, {}));
test("no byte of a bundle names a linked home folder or the folder behind it", LIMIT, (t) => leaks(t, { linked: true }));
test("no byte of a bundle of a project outside the home folder names the home folder", LIMIT, (t) => leaks(t, { outside: true }));

// A stack goes to standard error and from there into a bug report, and a usage error repeats an argument.
test("a stack and a usage error name no home folder", LIMIT, () => {
  const script = `import { printStack } from ${JSON.stringify(join(REPOSITORY, "src/terminal.ts"))};
    printStack(new Error("cannot open " + process.env.HOME + "/p/a.ts"));`;
  const env = { ...process.env, HOME };
  const stack = spawnSync(process.execPath, ["--input-type=module-typescript", "--eval", script], { env, encoding: "utf8" });
  assert.match(stack.stderr, /cannot open ~\/p\/a\.ts/);
  assert.ok(!stack.stderr.includes(USER), stack.stderr);
  const usage = spawnSync(process.execPath, [join(REPOSITORY, "src/cli.ts"), `${HOME}/p`], { env, encoding: "utf8" });
  assert.match(usage.stdout, /Unknown command: ~\/p/);
  assert.ok(!usage.stdout.includes(USER), usage.stdout);
});
