import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import type { TestContext } from "node:test";
import { replayTarget } from "../../src/evidence/replay.ts";
import { DIRECT } from "../../src/confine.ts";
import type { FunctionIr, Variable } from "../../src/lower/ir.ts";
import { folder, MODULE, opened } from "../unit/helpers/project.ts";
import { probeReplay, replayInContainer, writeWorkFolder, type ReplayModules, type ReplayRequest, type Value } from "../../src/evidence/container.ts";
import { loadSchema } from "../../src/json.ts";
import type { HostEnvironment } from "../../src/process.ts";
import { checkContainerEngine, type HostConfig } from "../../src/toolchain.ts";
import { HANG_MS } from "../unit/helpers/hang.ts";
import { programsEnded, waitFor } from "../unit/helpers/wait.ts";

// Docker gets these as empty variables, so that it cannot fill them from its own configuration.
const proxies = ["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "ALL_PROXY", "NO_PROXY"].flatMap((name) => [name, name.toLowerCase()]);

// CI runs this file once with each engine.
const engineName = (process.env.VIPER_TS_CONTAINER_ENGINE ?? "podman") as "podman" | "docker";
const path = process.env.VIPER_TS_CONTAINER_PATH ?? `/usr/bin/${engineName}`;
const lock = JSON.parse(readFileSync(new URL("../../toolchain.lock.json", import.meta.url), "utf8"));
const image: string = lock.replayImage;
const check = (containerEngine: "podman" | "docker", containerPath: string) =>
  checkContainerEngine({ containerPath, containerEngine } as HostConfig, process.env as HostEnvironment);
const found = await check(engineName, path);
assert.ok("engine" in found, `no engine: ${JSON.stringify(found)}`);
const { engine } = found;

// Tests that are not about the time limit use one that no slow machine reaches.
const LIMIT = 300_000;
const slow = (name: string, fn: () => Promise<void>) => test(name, { timeout: 900_000 }, fn);
const noImage = `docker.io/library/node@sha256:${"0".repeat(64)}`;

const root = realpathSync(mkdtempSync(join(tmpdir(), "viper-ts-container-test-")));
const folders: string[] = [];
const newFolder = () => {
  const folder = mkdtempSync(join(root, "work-"));
  folders.push(folder);
  return folder;
};

const command = async (...args: string[]) => (await promisify(execFile)(engine.path, args)).stdout.trim();

// The containers of this run only: those that mount one of its folders.
async function containersIn(folder: string, ...more: string[]): Promise<string[]> {
  const names = (await command("ps", ...more, "--filter", "name=viper-ts-", "--format", "{{.Names}}")).split("\n");
  const found = await Promise.all(
    names.filter(Boolean).map(async (name) => {
      try {
        const source = await command("inspect", "--format", "{{range .Mounts}}{{.Source}}{{end}}", name);
        return source === folder || source.startsWith(`${folder}/`) ? name : undefined;
      } catch {
        return undefined; // Another test removed it in the meantime.
      }
    }),
  );
  return found.filter((name) => name !== undefined);
}
const all = (folder: string) => containersIn(folder, "--all");

async function until<T>(what: string, ms: number, probe: () => Promise<T | undefined>): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    const value = await probe();
    if (value !== undefined) return value;
  }
  assert.fail(`timed out: ${what}`);
}

after(async () => {
  for (const folder of folders) {
    for (const name of await all(folder)) await command("rm", "--force", name);
  }
  rmSync(root, { recursive: true, force: true });
});

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}.mjs`, import.meta.url));
const int = (value: bigint | number): Value => ({ type: "bigint", value: String(value) });
const bool = (value: boolean): Value => ({ type: "boolean", value });
const returned = (value: bigint | number) => ({ returned: int(value) });
const double = (bits: string): Value => ({ type: "number", value: bits });
// NaN, -0, Infinity, -Infinity, 5e-324 and 0.1.
const DOUBLES = [
  "7ff8000000000000", "8000000000000000", "7ff0000000000000", "fff0000000000000", "0000000000000001", "3fb999999999999a",
].map(double);
// `same` returns its argument. `otherNaN` returns a NaN with other bits than the one of the files.
const NUMBER_MODULE = `
  export function same(x) { return x; }
  export function otherNaN() {
    const view = new DataView(new ArrayBuffer(8));
    view.setBigUint64(0, 0xfff8000000000001n);
    return view.getFloat64(0);
  }
`;

async function replay(module: string, name: string, inputs: Value[][] = [[]], more: Partial<ReplayRequest> = {}, from = image) {
  const folder = newFolder();
  const request = { folder, module: fixture(module), export: name, inputs, timeoutMs: LIMIT, ...more };
  const result = await replayInContainer(engine, from, request);
  assert.deepEqual(await all(folder), [], "a container is left");
  return { ...result, folder };
}

// What the identity of a run must say of its work folder, read from the folder itself.
const listed = (folder: string, paths: Record<string, string> = {}) => readdirSync(folder)
  .filter((name) => name !== "harness.mjs" && name !== "module.mjs").sort()
  .map((name) => ({
    name, sha256: createHash("sha256").update(readFileSync(join(folder, name))).digest("hex"),
    ...(paths[name] !== undefined && { path: paths[name] }),
  }));

// Stands for a target of the number of an input: -1 never ends, -2 fills the memory, another needs that many ms.
const WAITS = `export function f(n) {
  if (n === -2n) { const all = []; for (;;) all.push(new Array(100000).fill(1.5)); }
  const end = Date.now() + Number(n);
  while (n < 0n || Date.now() < end);
  return n;
}
`;

// What a probe found, from the message of the error that it threw.
async function probe(name: string) {
  const { outcomes, failure } = await replay("probe", name);
  assert.equal(failure, null);
  const outcome = outcomes[0]!;
  assert.ok("threw" in outcome, JSON.stringify(outcome));
  return JSON.parse(outcome.threw.message);
}

describe("replay container", { concurrency: 2 }, () => {
  // With a longer limit than the 30 seconds of a replay: on a loaded computer the start of each worker takes
  // long, and these tests are about what an input does to the others.
  const waits = async (timeoutMs: number, ...inputs: number[]) => {
    const module = Buffer.from(WAITS);
    const request = { folder: newFolder(), module, export: "f", inputs: inputs.map((n) => [int(n)]), timeoutMs };
    const result = await replayInContainer(engine, image, request);
    assert.deepEqual(await all(request.folder), [], "a container is left");
    return result;
  };

  slow("an endless input takes nothing from the others, also one that needs two seconds", async () => {
    // The one that needs two seconds comes before the endless one: in the last round it then has all the time that
    // is left, also where a loaded computer was too slow for the round before. That it gets its turn behind an
    // endless one is tested without the computer's clock in tests/unit/replay.test.ts.
    const { outcomes, failure } = await waits(120_000, 1, 2000, -1, 3);
    assert.deepEqual(outcomes, [returned(1), returned(2000), null, returned(3)]);
    assert.equal(failure, "timeout");
  });

  slow("an input that fills the memory ends its worker and not the others", async () => {
    const { outcomes, failure } = await waits(LIMIT, 1, -2, 3);
    assert.deepEqual(outcomes, [returned(1), null, returned(3)]);
    assert.equal(failure, "incomplete");
  });

  // Each stopped input ends a worker and starts another one, within the limits of memory and processes.
  slow("many endless inputs leave the one behind them its turn", async () => {
    const { outcomes } = await waits(120_000, ...Array<number>(60).fill(-1), 5);
    assert.deepEqual(outcomes.at(-1), returned(5));
  });

  slow("a target with two imported files runs with them, and each file is named with its hash", async () => {
    const modules: ReplayModules = {
      files: [
        { name: "m1.mjs", path: "src/b.ts", javascript: 'export { h as g } from "./sub/c";\n' },
        { name: "m2.mjs", path: "src/sub/c.ts", javascript: "export function h(x) { return x * 2n; }\n" },
      ],
      links: [["module.mjs", "./b.js", "m1.mjs"], ["m1.mjs", "./sub/c", "m2.mjs"]],
    };
    const folder = newFolder();
    const module = Buffer.from('import { g } from "./b.js";\nexport function then(x) { return g(x); }\n');
    const request = { folder, module, modules, export: "then", inputs: [[int(21)]], timeoutMs: LIMIT };
    const result = await replayInContainer(engine, image, request);
    assert.deepEqual([result.outcomes, result.failure], [[returned(42)], null]);
    assert.deepEqual(result.identity.files, listed(folder, { "m1.mjs": "src/b.ts", "m2.mjs": "src/sub/c.ts" }));
    assert.deepEqual(result.identity.files.map(({ name }) => name),
      ["harness-worker.mjs", "hooks.mjs", "m1.mjs", "m2.mjs", "modules.json", "package.json"]);

    // A path that is not in the table loads nothing, also one to a file that is there.
    const refused = { ...request, folder: newFolder(), modules: { ...modules, links: modules.links.slice(0, 1) } };
    const { outcomes, failure } = await replayInContainer(engine, image, refused);
    assert.deepEqual([outcomes, failure], [[null], "exit"]);
  });

  slow("each input gives the returned value or the error, in order", async () => {
    const result = await replay("calls", "quotient", [[int(-7), int(2)], [int(1), int(0)], [int(2n ** 80n), int(-1)]]);
    assert.deepEqual(result.outcomes, [
      returned(-3),
      { threw: { name: "RangeError", message: "Division by zero" } },
      returned(-(2n ** 80n)),
    ]);
    assert.equal(result.failure, null);
    assert.deepEqual(result.identity, {
      image,
      moduleSha256: createHash("sha256").update(fixture("calls")).digest("hex"),
      harnessSha256: createHash("sha256").update(readFileSync(new URL("../../src/evidence/harness.mjs", import.meta.url))).digest("hex"),
      files: listed(result.folder),
    });
    assert.deepEqual(readdirSync(result.folder).sort(),
      ["harness-worker.mjs", "harness.mjs", "hooks.mjs", "module.mjs", "modules.json", "package.json"]);
    assert.equal(statSync(result.folder).mode & 0o777, 0o755);
    for (const name of readdirSync(result.folder)) assert.equal(statSync(join(result.folder, name)).mode & 0o777, 0o644);
  });

  slow("objects, shared and separate, pass into the container and their fields and accesses come back", async () => {
    const module = new TextEncoder().encode(RECORD_MODULE);
    for (const name of ["update", "swap", "named"]) {
      const cases = RECORD_CASES.filter((one) => one.name === name);
      const request = { folder: newFolder(), module, export: name, inputs: cases.map(({ input }) => input), timeoutMs: LIMIT };
      const { outcomes, failure } = await replayInContainer(engine, image, request);
      assert.equal(failure, null);
      assert.deepEqual(outcomes, cases.map(({ line: expected }) => ({ ...expected, agree: true })));
    }
  });

  slow("boolean values pass both ways", async () => {
    const { outcomes } = await replay("calls", "not", [[bool(true)], [bool(false)]]);
    assert.deepEqual(outcomes, [{ returned: bool(false) }, { returned: bool(true) }]);
  });

  slow("number values pass both ways with the same digits, and there is one NaN", async () => {
    const run = async (name: string, inputs: Value[][]) => {
      const module = new TextEncoder().encode(NUMBER_MODULE);
      const request = { folder: newFolder(), module, export: name, inputs, timeoutMs: LIMIT };
      const { outcomes, failure } = await replayInContainer(engine, image, request);
      assert.equal(failure, null);
      return outcomes;
    };
    assert.deepEqual(await run("same", DOUBLES.map((value) => [value])), DOUBLES.map((value) => ({ returned: value })));
    assert.deepEqual(await run("otherNaN", [[]]), [{ returned: double("7ff8000000000000") }]);
  });

  slow("a module that exports then is not called while it loads", async () => {
    const { outcomes, failure } = await replay("calls", "abs", [[int(-1)]]);
    assert.deepEqual(outcomes, [returned(1)]);
    assert.equal(failure, null);
    assert.deepEqual((await replay("calls", "then", [[int(-2)]])).outcomes, [returned(2)]);
  });

  slow("another type or another error does not stop later inputs", async () => {
    const { outcomes, failure } = await replay("calls", "mixed", [[int(7)], [int(8)], [int(1)]]);
    assert.deepEqual(outcomes[0], { returned: { type: "other" } });
    assert.ok("threw" in outcomes[1]! && outcomes[1].threw.name === "RangeError");
    assert.notEqual((outcomes[1] as { threw: { message: string } }).threw.message, "Division by zero");
    assert.deepEqual(outcomes[2], returned(1));
    assert.equal(failure, null);
  });

  slow("the default time limit ends a module that never ends and removes its container", async () => {
    const started = performance.now();
    const inputs = [[int(1)], [int(9)], [int(2)]];
    const { outcomes, failure } = await replay("calls", "mixed", inputs, { timeoutMs: undefined });
    assert.equal(failure, "timeout");
    // The endless input takes nothing from the one behind it. A slow machine may not even reach that one.
    if (outcomes[0] !== null) assert.deepEqual(outcomes[0], returned(1));
    assert.equal(outcomes[1], null);
    if (outcomes[2] !== null) assert.deepEqual(outcomes[2], returned(2));
    assert.ok(performance.now() - started >= 30000);
  });

  slow("a longer time limit also lets the container run longer", async () => {
    const { outcomes, failure } = await replay("calls", "mixed", [[int(6)]]);
    assert.equal(failure, null);
    assert.deepEqual(outcomes, [returned(6)]);
  });

  slow("at the output limit the complete lines count", async () => {
    const inputs = Array.from({ length: 20 }, (_, n) => [int(n)]);
    const { outcomes, failure } = await replay("calls", "long", inputs);
    assert.equal(failure, "output_limit");
    assert.ok("threw" in outcomes[0]! && outcomes[0].threw.message.startsWith("0 xxx"));
    assert.ok(outcomes[14] !== null, "a complete line below the limit is missing");
    assert.equal(outcomes[19], null);
  });

  slow("lines that a module prints are refused and the results still count", async () => {
    const { outcomes, failure } = await replay("prints", "id", [[int(5)], [int(6)]]);
    assert.deepEqual(outcomes, [returned(5), returned(6)]);
    assert.equal(failure, "invalid_output");
  });

  slow("a module that cannot be loaded fails without a result", async () => {
    const folder = newFolder();
    const module = new TextEncoder().encode("export function (");
    const result = await replayInContainer(engine, image, { folder, module, export: "f", inputs: [[]], timeoutMs: LIMIT });
    assert.deepEqual(result.outcomes, [null]);
    assert.equal(result.failure, "exit");
  });

  slow("there is no network", async () => {
    const found = await probe("network");
    assert.deepEqual(found.external, []);
    assert.deepEqual(found.attempts, ["EAI_AGAIN", "ENETUNREACH"]);
  });

  slow("no file or folder can be written", async () => {
    const found = await probe("writes");
    assert.ok(found.tried > 1000, `${found.tried} attempts`);
    // The one exception, with the arguments of the design: message queues of the
    // container's own IPC namespace, which hold no file data and end with it.
    assert.deepEqual(found.written.filter((path: string) => path !== "/dev/mqueue/viper-ts-probe"), []);
  });

  slow("host files cannot be read", async () => {
    const secret = join(root, "secret");
    writeFileSync(secret, "secret");
    const folder = newFolder();
    const paths = [secret, homedir(), join(folder, "..", "secret")];
    const module = new TextEncoder().encode(
      `import { existsSync } from "node:fs";
       export function seen() { return ${JSON.stringify(paths)}.some((path) => existsSync(path)); }`,
    );
    const request = { folder, module, export: "seen", inputs: [[]], timeoutMs: LIMIT };
    const { outcomes } = await replayInContainer(engine, image, request);
    assert.deepEqual(outcomes, [{ returned: bool(false) }]);
  });

  slow("no host variable or credential is passed on", async () => {
    process.env.VIPER_TS_SECRET = "viper-ts-secret-value";
    process.env.HTTPS_PROXY = "http://user:viper-ts-secret-value@proxy.invalid";
    const env = await probe("environment");
    assert.doesNotMatch(JSON.stringify(env), /viper-ts-secret-value/);
    const own = ["HOME", "HOSTNAME", "NODE_VERSION", "PATH", "YARN_VERSION", "container"];
    if (engine.name === "docker") {
      for (const name of proxies) assert.equal(env[name], "", name);
      own.push(...proxies);
    }
    assert.deepEqual(Object.keys(env).filter((name) => !own.includes(name)), []);
    assert.notEqual(env.HOME, homedir());
  });

  test("Docker passes on no proxy of ~/.docker/config.json", { timeout: 900_000 }, async (t) => {
    if (engine.name !== "docker") {
      return t.skip("needs real Docker: Podman does not read this file, also not under the name docker. CI runs it");
    }
    const home = mkdtempSync(join(root, "home-"));
    const proxy = "http://user:viper-ts-dummy-password@proxy.invalid:3128";
    const configured = { httpProxy: proxy, httpsProxy: proxy, ftpProxy: proxy, allProxy: proxy, noProxy: "viper-ts-dummy-password.invalid" };
    mkdirSync(join(home, ".docker"));
    writeFileSync(join(home, ".docker", "config.json"), JSON.stringify({ proxies: { default: configured } }));
    const request = { folder: newFolder(), module: fixture("probe"), export: "environment", inputs: [[]], timeoutMs: LIMIT };
    const { outcomes } = await replayInContainer({ ...engine, env: { ...engine.env, HOME: home } }, image, request);
    const outcome = outcomes[0]!;
    assert.ok("threw" in outcome, JSON.stringify(outcome));
    assert.doesNotMatch(outcome.threw.message, /viper-ts-dummy-password/);
  });

  slow("the process is not root, has no privileges and has the limits", async () => {
    assert.deepEqual(await probe("identity"), {
      uid: 65534,
      gid: 65534,
      capabilities: Array(3).fill("0000000000000000"),
      noNewPrivileges: "1",
      memory: String(512 * 1024 * 1024),
      swap: "0",
      processes: "64",
      node: `v${lock.tools.node.version}`,
    });
  });

  slow("new processes are refused at the limit", async () => {
    const { outcomes, failure } = await replay("probe", "processes");
    assert.equal(failure, null);
    const outcome = outcomes[0] as { returned: { value: string } };
    const started = Number(outcome.returned.value);
    assert.ok(started > 0 && started < 64, `${started} processes started`);
  });

  slow("the memory limit ends the process and earlier results count", async () => {
    // The memory outside the heap of the worker ends the whole container. The large input is the last one: an
    // input behind it has its turn only when the memory does not fill within the first round.
    const { outcomes, failure } = await replay("probe", "memory", [[int(4)], [int(1)], [int(100)]]);
    assert.deepEqual(outcomes, [returned(4), returned(1), null]);
    assert.equal(failure, "exit");
  });

  slow("the probe of an available engine finds nothing and leaves nothing", async () => {
    const temporary = join(root, "probe-tmp");
    mkdirSync(temporary);
    const before = process.env.TMPDIR;
    process.env.TMPDIR = temporary;
    // The folder is made before the first wait, so the variable can be restored here.
    const probed = probeReplay(engine, image, LIMIT);
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
    assert.equal(readdirSync(temporary).length, 1);
    assert.equal(await probed, undefined);
    assert.deepEqual(readdirSync(temporary), []);
    assert.deepEqual(await all(temporary), []);
  });

  // The engine, with the arguments of "run" changed on the way, as its configuration or a wrapper can do it.
  const altered = (edit: string) => {
    const path = join(newFolder(), "engine.cjs");
    writeFileSync(path, `#!${process.execPath}
const { spawnSync } = require("node:child_process");
let args = process.argv.slice(2);
if (args[0] === "run") args = ${edit};
process.exit(spawnSync(${JSON.stringify(engine.path)}, args, { stdio: "inherit" }).status ?? 125);
`, { mode: 0o755 });
    return { ...engine, path };
  };
  const without = (flag: string) => `args.filter((one) => one !== ${JSON.stringify(flag)})`;
  const added = (flag: string) => `["run", ${JSON.stringify(flag)}, ...args.slice(1)]`;

  slow("the probe sees a mount of the host and each confinement that was taken away", async () => {
    assert.equal(await probeReplay(altered("args"), image, LIMIT), undefined);
    const host = newFolder();
    writeFileSync(join(host, "secret"), "");
    for (const edit of [
      added(`--volume=${host}:/host:ro`), without("--cap-drop=ALL"), without("--security-opt=no-new-privileges"),
      without("--ipc=none"), added("--security-opt=seccomp=unconfined"),
    ]) {
      assert.equal(await probeReplay(altered(edit), image, LIMIT), "not_confined", edit);
    }
  });

  // The last one counts: this comes behind the empty proxy variables of Docker.
  const inserted = (flags: string[]) =>
    altered(`[...args.slice(0, args.indexOf("--entrypoint=timeout")), ...${JSON.stringify(flags)}, ...args.slice(args.indexOf("--entrypoint=timeout"))]`);

  slow("the probe accepts only the variables and mounts that an engine gives, and names the others", async () => {
    // A host folder on disk, or on a tmpfs, whose type a kernel folder also can have.
    const shared = mkdtempSync("/dev/shm/viper-ts-container-test-");
    try {
      const hostFolder = (parent: string, file?: string) => {
        const folder = mkdtempSync(join(parent, "host-"));
        if (file !== undefined) writeFileSync(join(folder, file), "");
        // The user in the container is not the owner.
        chmodSync(folder, 0o755);
        return folder;
      };
      const volume = (folder: string, point: string, mode = "ro") => `--volume=${folder}:${point}:${mode}`;
      // A folder that is listed as hidden and that not every engine hides: Docker and Podman 5.4 do not,
      // Podman 4.9 does. Unhidden, so that the volume shows.
      const block = (folder: string, mode?: string) => [
        ...(engine.name === "podman" ? ["--security-opt=unmask=/sys/dev/block"] : []),
        volume(folder, "/sys/dev/block", mode),
      ];
      const mount = 'mount point "/sys/dev/block"';
      // The name of the folder that crun 1.24 and later bind to hide a folder.
      const ownEmpty = join(mkdtempSync(join(root, "state-")), ".empty-directory");
      mkdirSync(ownEmpty);
      chmodSync(ownEmpty, 0o755);
      const variable = (name: string, value = "s3cret"): [string, string[], string] =>
        [`${name} set`, [`--env=${name}=${value}`], `environment variable "${name}"`];
      const cases: [string, string[], string?][] = [
        variable("SECRET_TOKEN"),
        // An expected name, but Viper-TS gives a proxy variable only without a value.
        variable("http_proxy"),
        // Expected names with other values than those of the image and the engine.
        variable("NODE_VERSION"), variable("YARN_VERSION"), variable("container"), variable("HOME"), variable("HOSTNAME"),
        variable("PATH", "/usr/local/bin:/usr/bin:/s3cret"),
        ["a folder on disk over a hidden folder", block(hostFolder(root, "secret")), mount],
        ["a tmpfs over a hidden folder", block(hostFolder(shared, "secret")), mount],
        // Empty now, and the host can put a file into it at any time.
        ["an empty folder on disk over a hidden folder", block(hostFolder(root)), mount],
        ["an empty writable folder on disk over a hidden folder", block(hostFolder(root), "rw"), mount],
        ["an empty folder of a tmpfs over a hidden folder", block(hostFolder(shared)), mount],
        ["a writable folder with the name that crun uses", block(ownEmpty, "rw"), mount],
        ["a read-only folder with the name that crun uses", block(ownEmpty)],
        ["a folder on disk over /dev/mqueue", [volume(hostFolder(root), "/dev/mqueue")], 'mount point "/dev/mqueue"'],
        ["a tmpfs over /dev/mqueue", [volume(hostFolder(shared), "/dev/mqueue")], 'mount point "/dev/mqueue"'],
      ];
      const got = [];
      for (const [name, flags] of cases) {
        const found: string[] = [];
        const reason = await probeReplay(inserted(flags), image, LIMIT, undefined, (what) => found.push(what));
        got.push([name, reason, ...found]);
      }
      assert.deepEqual(got, cases.map(([name, , named]) => (named ? [name, "not_confined", named] : [name, undefined])));
    } finally {
      rmSync(shared, { recursive: true, force: true });
    }
  });

  slow("the probe sees a hidden folder that the engine was told to show", async () => {
    const all = engine.name === "podman" ? "--security-opt=unmask=ALL" : "--security-opt=systempaths=unconfined";
    const found: string[] = [];
    assert.equal(await probeReplay(inserted([all]), image, LIMIT, undefined, (what) => found.push(what)), "not_confined");
    // What the folder holds depends on the computer. /sys/firmware holds something on each.
    assert.match(found.join(), /folder "\/sys\/firmware"/);
  });

  slow("a missing image and a failed test run are reported", async () => {
    const started = performance.now();
    const reason = await probeReplay(engine, noImage, LIMIT);
    // The inspection always has 120 seconds. Past them it has given no answer.
    const unanswered = reason === "engine_timeout" && performance.now() - started >= 120_000;
    assert.ok(reason === "image_missing" || unanswered, `${reason}`);
    // No container starts within a millisecond.
    assert.equal(await probeReplay(engine, image, 1, 1), "engine_timeout");
  });

  slow("a replay does not download a missing image", async () => {
    const { outcomes, failure, started } = await replay("calls", "abs", [[int(1)]], {}, noImage);
    assert.deepEqual(outcomes, [null]);
    assert.equal(failure, "exit");
    assert.equal(started, false);
  });

  test("Podman's own limit does not take the time of a late start from the program", { timeout: 900_000 }, async (t) => {
    if (engine.name !== "podman") return t.skip("Docker has no time limit from outside the container");
    // Stands before the OCI runtime and lets 75 seconds pass before a container starts.
    const state = mkdtempSync(join(root, "late-"));
    const script = (name: string, text: string) => {
      const file = join(state, name);
      writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
      return file;
    };
    const runtime = await command("info", "--format", "{{.Host.OCIRuntime.Path}}");
    mkdirSync(join(state, "runtime"));
    // With the runtime's own name, by which Podman knows what it can do.
    const late = script(
      `runtime/${basename(runtime)}`,
      `for a in "$@"; do if [ "$a" = start ]; then sleep 75; break; fi; done\nexec '${runtime}' "$@"`,
    );
    const through = { ...engine, path: script("engine", `exec '${engine.path}' --runtime='${late}' "$@"`) };
    const folder = newFolder();
    // A limit from outside that is 10 seconds longer than the program's and counts from the creation ends at 70.
    // The limit of the engine is far above what a loaded computer needs beside those 75 seconds.
    const limits = { timeoutMs: 60_000, engineTimeoutMs: HANG_MS };
    const request = { folder, module: fixture("calls"), export: "abs", inputs: [[int(-3)]], ...limits };
    const { outcomes, failure } = await replayInContainer(through, image, request);
    assert.equal(failure, null);
    assert.deepEqual(outcomes, [returned(3)]);
    assert.deepEqual(await all(folder), [], "a container is left");
  });

  const client = (folder: string, timeoutMs: number, through = engine, call = ["calls", "mixed"]) =>
    spawn(
      process.execPath,
      [new URL("fixtures/client.ts", import.meta.url).pathname, JSON.stringify([through, image, folder, timeoutMs, ...call])],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
  const running = (folder: string) => until("the container runs", HANG_MS, async () => (await containersIn(folder))[0]);
  const ended = (child: ReturnType<typeof client>) =>
    new Promise<number | string | null>((resolve) => child.on("exit", (code, signal) => resolve(code ?? signal)));

  slow("SIGTERM stops the client, removes the container by its name once and waits for that", async () => {
    const state = mkdtempSync(join(root, "stand-in-"));
    const path = new URL("fixtures/engine.sh", import.meta.url).pathname;
    const log = () => (existsSync(join(state, "log")) ? readFileSync(join(state, "log"), "utf8") : "");
    const child = client(newFolder(), LIMIT, { ...engine, name: "podman", path, env: { STATE: state } });
    const exit = ended(child);
    const name = await until("the client runs", HANG_MS, async () => /^run (viper-ts-[0-9a-f-]+)\n/.exec(log())?.[1]);
    child.kill("SIGTERM");
    assert.equal(await exit, 143);
    assert.equal(log(), `run ${name}\nrm --force --time=0 ${name} client=stopped\n`);
  });

  slow("after SIGTERM to Viper-TS no container is left", async () => {
    const folder = newFolder();
    const child = client(folder, LIMIT);
    const exit = ended(child);
    await running(folder);
    const signalled = performance.now();
    child.kill("SIGTERM");
    assert.equal(await exit, 143);
    // The exit waits for the removal, so this is about how long the removal took.
    const took = Math.round(performance.now() - signalled);
    assert.deepEqual(await all(folder), [], `a container is left; the exit came ${took} ms after SIGTERM, and a cleanup step may take 30000 ms`);
  });

  // Ends Viper-TS and then the engine client with SIGKILL, so that nothing is left to remove the container.
  async function killed(child: ReturnType<typeof client>, folder: string, name: string): Promise<void> {
    const exit = ended(child);
    child.kill("SIGKILL");
    await exit;
    // Rootless Podman starts itself again, so more than one process can be the client.
    const clients = readdirSync("/proc").filter((pid) => {
      try {
        return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").includes(`--name=${name}`);
      } catch {
        return false;
      }
    });
    assert.ok(clients.length > 0, "no client process");
    for (const pid of clients) process.kill(Number(pid), "SIGKILL");
    assert.deepEqual(await containersIn(folder), [name], "nothing but the container itself may end it");
    await until("the container is gone", 2 * LIMIT, async () => ((await all(folder)).length === 0 ? true : undefined));
  }

  test("a module that stops the limit inside does not outlive the limit outside", { timeout: 900_000 }, async (t) => {
    if (engine.name !== "podman") return t.skip("Docker has no time limit from outside the container");
    // With Yama, only 0 lets the module trace PID 1, which is not its child. Without the file there is no Yama.
    const yama = "/proc/sys/kernel/yama/ptrace_scope";
    const scope = existsSync(yama) ? readFileSync(yama, "utf8").trim() : "0";
    if (scope !== "0") {
      return t.skip(`ptrace is not allowed here: ${yama} is ${scope}. Ubuntu sets 1; CI sets 0`);
    }
    const folder = newFolder();
    const child = client(folder, 120_000, engine, ["stop", "stop"]);
    let printed = "";
    child.stdout!.on("data", (data) => (printed += data));
    let closed = false;
    child.on("close", () => (closed = true));
    const name = await running(folder);
    await until("PID 1 is stopped", LIMIT, async () => {
      // The module never returns once it has stopped PID 1.
      if (closed) assert.fail(`the replay ended before PID 1 was stopped: ${printed}`);
      try {
        return /^State:\s+t/m.test(await command("exec", name, "cat", "/proc/1/status")) ? true : undefined;
      } catch {
        return undefined;
      }
    });
    await killed(child, folder, name);
  });

  slow("after SIGKILL of Viper-TS and the engine client the container ends by itself", async () => {
    const folder = newFolder();
    // The limit inside is then 130 seconds.
    const child = client(folder, 120_000);
    const name = await running(folder);
    assert.match(await command("inspect", "--format", "{{json .Config.Cmd}}", name), /"--signal=KILL","130",/);
    await killed(child, folder, name);
  });
});

const standInPath = new URL("fixtures/engine.sh", import.meta.url).pathname;
function standIn(output?: string, name: "podman" | "docker" = "podman") {
  const state = mkdtempSync(join(root, "stand-in-"));
  if (output !== undefined) writeFileSync(join(state, "output"), output);
  return { state, engine: { ...engine, name, path: standInPath, env: { STATE: state } } };
}
const line = (index: number, value: Value | { type: "other" } = int(index)) =>
  `${JSON.stringify({ index, returned: value })}\n`;

async function printed(output: string, inputs: number) {
  const { engine } = standIn(output);
  const request = { folder: newFolder(), module: fixture("calls"), export: "abs", inputs: Array(inputs).fill([int(0)]) };
  return replayInContainer(engine, image, { ...request, timeoutMs: LIMIT });
}

// How many lines of the output were parsed, among those that `which` picks. Not
// mock.method(), which keeps every call: a flood would fill the memory.
async function parses(which: (text: string) => boolean, action: () => Promise<void>): Promise<number> {
  const parse = JSON.parse;
  let count = 0;
  JSON.parse = (text, reviver) => {
    if (which(text)) count++;
    return parse(text, reviver);
  };
  try {
    await action();
    return count;
  } finally {
    JSON.parse = parse;
  }
}

// A project whose files the real modulesOf lists: the target is `f` of src/main.ts.
async function across(t: TestContext, files: Record<string, string>) {
  const project = await opened(t, folder(t, { ...MODULE, ...files }));
  const target = await project.target("src/main.ts", "f");
  return { target, modulesOf: () => project.modulesOf(target) };
}

// Runs `f` with the files that modulesOf lists for it.
async function acrossRun(t: TestContext, files: Record<string, string>, inputs: Value[][]) {
  const { target, modulesOf } = await across(t, files);
  const modules = await modulesOf();
  assert.ok(!("reason" in modules), JSON.stringify(modules));
  const work = newFolder();
  const module = Buffer.from(target.javascript!);
  const result = await replayInContainer(engine, image, { folder: work, module, export: "f", inputs, modules, timeoutMs: LIMIT });
  assert.deepEqual(await all(work), [], "a container is left");
  assert.equal(result.failure, null);
  assert.deepEqual(result.identity.files, listed(work, Object.fromEntries(modules.files.map(({ name, path }) => [name, path]))));
  return { outcomes: result.outcomes, modules };
}

const unary = (name: string, body: string, result = "bigint") => `export function ${name}(x: bigint): ${result} { ${body} }\n`;

// Each case is a project, its inputs, the value of each and the files that are loaded.
const ACROSS: [string, Record<string, string>, bigint[], Value[], string[]][] = [
  ["a chain of re-exports", {
    "src/main.ts": `import { g } from "./a.js";\n${unary("f", "return g(x);")}`,
    "src/a.ts": 'export { g } from "./b.js";\n',
    "src/b.ts": 'export { h as g } from "./c.js";\n',
    "src/c.ts": unary("h", "return x + 7n;"),
  }, [1n, 2n], [int(8), int(9)], ["src/a.ts", "src/b.ts", "src/c.ts"]],
  // main imports a, a imports b, and b imports a and main. Every function exists before any file is evaluated.
  ["circles, one through the target's file", {
    "src/main.ts": `import { even } from "./a.js";\n${unary("f", "return even(x);", "boolean")}${unary("zero", "return x === 0n;", "boolean")}`,
    "src/a.ts": `import { odd } from "./b.js";\n${unary("even", "return x === 0n ? true : odd(x - 1n);", "boolean")}`,
    "src/b.ts": `import { even } from "./a.js";\nimport { zero } from "./main.js";\n${unary("odd", "return zero(x) ? false : even(x - 1n);", "boolean")}`,
  }, [4n, 7n], [bool(true), bool(false)], ["src/a.ts", "src/b.ts"]],
  ["a file imported by two paths", {
    "src/main.ts": `import { a } from "./a.js";\nimport { b } from "./sub/b.js";\nimport { s } from "./shared.js";\n${unary("f", "return a(x) + b(x) + s(x);")}`,
    "src/a.ts": `import { s } from "./shared.js";\n${unary("a", "return s(x) * 10n;")}`,
    "src/sub/b.ts": `import { s } from "../shared.js";\n${unary("b", "return s(x) * 100n;")}`,
    "src/shared.ts": unary("s", "return x + 1n;"),
  }, [1n], [int(222)], ["src/a.ts", "src/sub/b.ts", "src/shared.ts"]],
  ["two files with a function of the same name", {
    "src/main.ts": `import { g } from "./a.js";\nimport { g as other } from "./b.js";\n${unary("f", "return g(x) * 100n + other(x);")}`,
    "src/a.ts": unary("g", "return x + 1n;"),
    "src/b.ts": unary("g", "return x + 10n;"),
  }, [2n], [int(312)], ["src/a.ts", "src/b.ts"]],
];

for (const [what, files, inputs, values, loaded] of ACROSS) {
  test(`replay across files: ${what}`, { timeout: 900_000 }, async (t) => {
    const { outcomes, modules } = await acrossRun(t, files, inputs.map((value) => [int(value)]));
    assert.deepEqual(outcomes, values.map((value) => ({ returned: value })));
    assert.deepEqual(modules.files.map(({ path }) => path), loaded);
  });
}

// A file of functions, types, imports and re-exports evaluates nothing when it is loaded, so none of its code can
// throw then: functions exist as soon as the files are linked. modulesOf refuses a file with any other statement.
test("replay across files: a file with a statement that runs when it loads is not loaded", { timeout: 900_000 }, async (t) => {
  const { modulesOf } = await across(t, {
    "src/main.ts": `import { g } from "./lib.js";\n${unary("f", "return g(x);")}`,
    "src/lib.ts": `${unary("g", "return x;")}throw new Error("loaded");\n`,
  });
  assert.deepEqual(await modulesOf(), { reason: "src/lib.ts has more than functions, types, named imports and named re-exports" });
});

// An export of a function that is only declared is a link error in Node: the files do not load, nothing runs,
// and the run has failed. No input gets a value.
test("replay across files: files that Node cannot link give no result", { timeout: 900_000 }, async (t) => {
  const { target, modulesOf } = await across(t, {
    "src/main.ts": `import { g } from "./lib.js";\n${unary("f", "return g(x);")}`,
    "src/lib.ts": `declare function d(x: bigint): bigint;\nexport { d };\n${unary("g", "return x;")}`,
  });
  const modules = await modulesOf();
  assert.ok(!("reason" in modules), JSON.stringify(modules));
  const work = newFolder();
  const module = Buffer.from(target.javascript!);
  const result = await replayInContainer(engine, image, { folder: work, module, export: "f", inputs: [[int(1)]], modules, timeoutMs: LIMIT });
  assert.deepEqual(await all(work), [], "a container is left");
  assert.deepEqual([result.failure, result.outcomes], ["exit", [null]]);
});

// A function f(x) without a loop or a call, whose file imports another function.
const X: Variable = { kind: "parameter", index: 0, name: "x", type: "bigint" };
const at = { file: "src/main.ts", startByte: 0, endByte: 1, startUtf16: 0, endUtf16: 1 };
const contract = (operator: "===" | "!==", id: string): FunctionIr => ({
  name: "f", span: at, parameters: [X], locals: [], returnType: "bigint", callees: [], body: [], fields: [], effects: [],
  requires: [],
  ensures: [{
    id, span: at,
    expression: {
      kind: "binary", operator, type: "boolean", span: at, right: { kind: "variable", variable: X, type: "bigint", span: at },
      left: { kind: "variable", variable: { kind: "result", index: -1, name: "result", type: "bigint" }, type: "bigint", span: at },
    },
  }],
});

test("replay across files: a false contract of a function without a loop or a call is a found violation", { timeout: 900_000 }, async (t) => {
  const { target, modulesOf } = await across(t, {
    "src/main.ts": `import { g } from "./lib.js";\n${unary("f", "return x + 1n;")}${unary("h", "return g(x);")}`,
    "src/lib.ts": unary("g", "return x;"),
  });
  const judged = async (fn: FunctionIr) => {
    const work = newFolder();
    const got = await replayTarget({
      fn, target, counterexamples: [], model: [], userInputs: [], folder: work, modules: modulesOf, start: DIRECT,
      run: (request) => replayInContainer(engine, image, request),
    });
    assert.deepEqual(await all(work), [], "a container is left");
    return { ...got, files: listed(work, { "m1.mjs": "src/lib.ts" }) };
  };
  const violated = await judged(contract("===", "ensures[0]"));
  assert.ok(violated.replay.status === "violation_found", JSON.stringify(violated.replay));
  assert.equal(violated.replay.clauseId, "ensures[0]");
  assert.deepEqual(violated.replay.executionIdentity!.files, violated.files);
  const held = await judged(contract("!==", "ensures[0]"));
  assert.equal(held.replay.status, "no_violation_found", held.problem);
  assert.deepEqual(held.record!.executionIdentity.files, held.files);
});

test("stand-in: reading stops after 100 refused lines", async () => {
  const flood = line(0) + "\n".repeat(16 * 1024 * 1024 - 1000) + line(1);
  const count = await parses((text) => text === "", async () => {
    const { outcomes, failure } = await printed(flood, 2);
    assert.deepEqual(outcomes, [returned(0), null]);
    assert.equal(failure, "invalid_output");
  });
  assert.equal(count, 100);
});

test("stand-in: a line after 99 refused lines is read", async () => {
  const { outcomes, failure } = await printed("junk\n".repeat(99) + line(0), 1);
  assert.deepEqual(outcomes, [returned(0)]);
  assert.equal(failure, "invalid_output");
});

test("stand-in: output without any line feed is not parsed", async () => {
  const count = await parses((text) => text.length > 1_000_000, async () => {
    const { outcomes, failure } = await printed("x".repeat(16 * 1024 * 1024), 1);
    assert.deepEqual(outcomes, [null]);
    assert.equal(failure, "invalid_output");
  });
  assert.equal(count, 0);
});

test("stand-in: lines come in any order, and a line cannot replace a result", async () => {
  const { outcomes, failure } = await printed(line(1) + line(1, int(5)) + line(0), 2);
  assert.deepEqual(outcomes, [returned(0), returned(1)]);
  assert.equal(failure, "invalid_output");
});

test("stand-in: a line for an input that does not exist is refused", async () => {
  const { outcomes, failure } = await printed(line(2) + line(0), 2);
  assert.deepEqual(outcomes, [returned(0), null]);
  assert.equal(failure, "invalid_output");
});

test("stand-in: an unfinished last line does not count", async () => {
  const { outcomes, failure } = await printed(line(0) + line(1).trimEnd(), 2);
  assert.deepEqual(outcomes, [returned(0), null]);
  assert.equal(failure, "invalid_output");
});

for (const name of ["podman", "docker"] as const) {
  test(`stand-in: the arguments for ${name} are those of the design`, async () => {
    const { engine, state } = standIn(line(0), name);
    const folder = newFolder();
    const request = { folder, module: fixture("calls"), export: "abs", inputs: [[int(0)]] };
    await replayInContainer(engine, image, request);
    const args = readFileSync(join(state, "arguments"), "utf8").trimEnd().split("\n");
    assert.match(args[4]!, /^--name=viper-ts-[0-9a-f-]{36}$/);
    const podman = (...only: string[]) => (name === "podman" ? only : []);
    assert.deepEqual(args.toSpliced(4, 1), [
      "run", "--rm", "--interactive", "--pull=never", "--network=none",
      "--read-only", ...podman("--read-only-tmpfs=false"), "--cap-drop=ALL",
      "--security-opt=no-new-privileges", "--ipc=none", "--user=65534:65534", "--memory=512m",
      "--memory-swap=512m", "--pids-limit=64", "--log-driver=none",
      ...podman("--timeout=160", "--no-hosts"),
      ...(name === "docker" ? proxies.map((proxy) => `--env=${proxy}=`) : []),
      `--mount=type=bind,src=${folder},dst=/work,readonly`, "--workdir=/work",
      "--entrypoint=timeout", image, "--signal=KILL", "40", "node", "/work/harness.mjs",
    ]);
  });
}

test("stand-in: a comma in the folder path is refused before the engine starts", async () => {
  const { engine, state } = standIn(line(0));
  const folder = mkdtempSync(join(root, "a,readonly=false-"));
  const request = { folder, module: fixture("calls"), export: "abs", inputs: [[int(0)]] };
  await assert.rejects(replayInContainer(engine, image, request), /comma/);
  assert.ok(!existsSync(join(state, "arguments")));
});

test("stand-in: the probe accepts exactly 7n", async () => {
  const probed = (value: Value | { type: "other" }) => probeReplay(standIn(line(0, value)).engine, image);
  assert.equal(await probed(int(7)), undefined);
  for (const value of [int(8), bool(true), { type: "other" as const }]) {
    assert.equal(await probed(value), "test_run_failed");
  }
});

test("stand-in: an inspection that does not end by itself is not a missing image", async () => {
  const { engine, state } = standIn(line(0, int(7)));
  writeFileSync(join(state, "killed-inspect"), "");
  assert.equal(await probeReplay(engine, image), "test_run_failed");
});

// One replay with a stand-in that is prepared by the files in `state`.
async function standInReplay(files: Record<string, string>, output: string | undefined, limits: Partial<ReplayRequest>) {
  const { engine, state } = standIn(output);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(state, file), text);
  const request = { folder: newFolder(), module: fixture("calls"), export: "abs", inputs: [[int(0)]] };
  const result = await replayInContainer(engine, image, { ...request, ...limits });
  const log = () => readFileSync(join(state, "log"), "utf8").trimEnd().split("\n");
  return { ...result, log };
}

// Waits for what a stand-in does, with a clock that the test does not mock.
const reached = (state: string, file: string, work: Promise<unknown>) =>
  waitFor(() => existsSync(join(state, file)), `the stand-in wrote ${file}`, work);

test("stand-in: the time to start the container is not taken from the program", async (t) => {
  const { engine, state } = standIn(line(0));
  writeFileSync(join(state, "slow-start"), "");
  // So that the stand-in also ends when the test fails.
  t.after(() => writeFileSync(join(state, "go"), ""));
  const real = globalThis.setTimeout;
  await programsEnded();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request = { folder: newFolder(), module: fixture("calls"), export: "abs", inputs: [[int(0)]] };
  const replayed = replayInContainer(engine, image, { ...request, timeoutMs: 2000 });
  await reached(state, "arguments", replayed);
  // The engine is asked five times whether the container runs, each time a second after its last answer, so
  // more than the limit of the program passes before the container starts. The clock moves on until then.
  const asked = () => (existsSync(join(state, "inspects")) ? readFileSync(join(state, "inspects"), "utf8").length : 0);
  // A replay that ended has no container left to ask about.
  let over = false;
  void replayed.finally(() => (over = true));
  while (!over && asked() < 5 && !existsSync(join(state, "removals"))) {
    t.mock.timers.tick(10);
    await new Promise((done) => real(done, 10));
  }
  assert.ok(!existsSync(join(state, "removals")), "the container was removed before it started");
  writeFileSync(join(state, "go"), "");
  const { outcomes, failure } = await replayed;
  assert.deepEqual(outcomes, [returned(0)]);
  assert.equal(failure, null);
  // Only the removal at the end: the limit of the program did not pass.
  assert.equal(readFileSync(join(state, "removals"), "utf8"), "rm\n");
});

test("stand-in: a program past its limit is removed by name while the client still waits", async () => {
  // The limit for the engine is the default one, so only the limit of the program can end this.
  const { failure, log, started } = await standInReplay({ "rm-kills": "" }, undefined, { timeoutMs: 500 });
  assert.equal(failure, "timeout");
  assert.equal(started, true);
  const [run, removal] = log();
  assert.equal(removal, `rm --force --time=0 ${run!.slice("run ".length)} client=running`);
});

test("stand-in: a container that never starts ends at the limit of the engine and is removed by name", async (t) => {
  const { engine, state } = standIn();
  for (const file of ["never-starts", "rm-kills"]) writeFileSync(join(state, file), "");
  await programsEnded();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request = { folder: newFolder(), module: fixture("calls"), export: "abs", inputs: [[int(0)]] };
  const replayed = replayInContainer(engine, image, { ...request, timeoutMs: 500, engineTimeoutMs: 10_000 });
  const log = () => (existsSync(join(state, "log")) ? readFileSync(join(state, "log"), "utf8").trimEnd().split("\n") : []);
  await waitFor(() => log().length > 0, "the stand-in was started", replayed);
  const client = Number(readFileSync(join(state, "client"), "utf8"));
  // So that the stand-in does not stay when the test fails. Never 0 or 1, which would name more processes.
  t.after(() => {
    if (client > 1 && existsSync(`/proc/${client}`)) process.kill(client, "SIGKILL");
  });
  // The signals to the group of the client. They are sent at once when a limit passes.
  const kill = t.mock.method(process, "kill");
  const stopped = () => kill.mock.calls.some((call) => call.arguments[0] === -client);
  t.mock.timers.tick(10_499);
  assert.ok(!stopped(), "the client was stopped before the limit of the engine");
  t.mock.timers.tick(1);
  assert.ok(stopped(), "the limit of the engine did not stop the client");
  const { outcomes, failure, started } = await replayed;
  assert.equal(started, false);
  assert.deepEqual(outcomes, [null]);
  assert.equal(failure, "timeout");
  const [run, ...removals] = log();
  assert.deepEqual(removals, [`rm --force --time=0 ${run!.slice("run ".length)} client=stopped`]);
});

// R-SEC-04: a container that ran is identified, also when it printed no line.
test("stand-in: a container that was seen running has started, also without a line", async (t) => {
  // The client fails once Viper-TS has taken the answer "running": it then sets the limit of the program, which
  // is told by its length from the other timers.
  const PROGRAM_LIMIT = 123_456;
  const { engine, state } = standIn();
  writeFileSync(join(state, "dies-when-seen"), "");
  const set = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", ((fire: () => void, ms?: number) => {
    if (ms === PROGRAM_LIMIT) writeFileSync(join(state, "go"), "");
    return set(fire, ms);
  }) as typeof setTimeout);
  const request = { folder: newFolder(), module: fixture("calls"), export: "abs", inputs: [[int(0)]] };
  const { outcomes, failure, started } = await replayInContainer(engine, image, { ...request, timeoutMs: PROGRAM_LIMIT });
  assert.deepEqual(outcomes, [null]);
  assert.equal(failure, "exit");
  assert.equal(started, true);
});

test("stand-in: the probe gives a slow inspection of the image more than 30 seconds", async (t) => {
  const { engine, state } = standIn(line(0, int(7)));
  writeFileSync(join(state, "slow-inspect"), "");
  await programsEnded();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const probed = probeReplay(engine, image);
  t.mock.timers.tick(30_000);
  writeFileSync(join(state, "go"), "");
  assert.equal(await probed, undefined);
});

// The harness alone, without a container. No round of it ends with the clock, so the lines come in the order of
// the inputs, however long one takes.
const CLOCK = new URL("../unit/fixtures/replay/clock.mjs", import.meta.url).href;

test("a thrown value that cannot be described gets fixed texts and the next input runs", async () => {
  const folder = newFolder();
  writeWorkFolder(folder, Buffer.from(
    `export function f(x) {
       if (x === 0n) throw { name: Object.create(null) };
       if (x === 1n) throw { name: "RangeError", get message() { throw new RangeError("Division by zero"); } };
       return x;
     }`,
  ));
  const inputs = [[int(0)], [int(1)], [int(2)]];
  const output = execFileSync(process.execPath, ["--import", CLOCK, join(folder, "harness.mjs")], {
    input: JSON.stringify({ schemaVersion: 1, export: "f", inputs }),
    encoding: "utf8",
    timeout: HANG_MS,
  });
  const fixed = { name: "Error", message: "The thrown value cannot be described" };
  assert.deepEqual(output.trimEnd().split("\n").map((text) => JSON.parse(text)), [
    { index: 0, threw: fixed },
    { index: 1, threw: fixed },
    { index: 2, returned: int(2) },
  ]);
});

// Runs the harness without a container on a module of its own.
function harness(module: string, name: string, inputs: unknown[]) {
  const folder = newFolder();
  writeWorkFolder(folder, Buffer.from(module));
  const output = execFileSync(process.execPath, ["--import", CLOCK, join(folder, "harness.mjs")], {
    input: JSON.stringify({ schemaVersion: 1, export: name, inputs }),
    encoding: "utf8",
    stdio: "pipe",
    timeout: HANG_MS,
  });
  return output.trimEnd().split("\n").map((text) => JSON.parse(text));
}

test("the harness decodes a number to the value of its digits and encodes it back", () => {
  const inputs = DOUBLES.map((value) => [value]);
  assert.deepEqual(harness(NUMBER_MODULE, "same", inputs), DOUBLES.map((value, index) => ({ index, returned: value })));
  // What the module gets is the number itself, not its text.
  const thrown = `export function f(x) { throw new Error(typeof x + " " + (Object.is(x, -0) ? "-0" : x)); }`;
  const messages = harness(thrown, "f", inputs).map(({ threw }) => threw.message);
  assert.deepEqual(messages, ["NaN", "-0", "Infinity", "-Infinity", "5e-324", "0.1"].map((text) => `number ${text}`));
  assert.deepEqual(harness(NUMBER_MODULE, "otherNaN", [[]]), [{ index: 0, returned: double("7ff8000000000000") }]);
});

// Records (M3 design "Replay"): an input with objects, and what the harness prints for it.
const reference = (ref: string) => ({ type: "record" as const, ref });
const object = (id: string, fields: Record<string, Value>) => ({ id, fields });
const records = (refs: string[], ...objects: ReturnType<typeof object>[]) => ({ arguments: refs.map(reference), objects });
const access = (operation: "read" | "write" | "other", id: string, field: string) => ({ operation, object: id, field });
const [MINUS_ZERO, NOT_A_NUMBER] = [double("8000000000000000"), double("7ff8000000000000")];
const RECORD_MODULE = `
  export function update(a, b) { a.value = a.value + 1n; return b.value; }
  export function swap(a, b) { const t = a.value; a.value = b.value; b.value = t; return a.value; }
  export function named(a, b) {
    a.then = a.then + 1n;
    a.toJSON = !a.toJSON;
    a.constructor = b.constructor + a.then;
    return a.constructor;
  }
`;
// A shared object, two objects, -0 and NaN, and fields named like what JavaScript looks for itself.
const RECORD_CASES = [
  {
    name: "update",
    input: records(["o0", "o0"], object("o0", { value: int(1) })),
    line: { returned: int(2), heap: [object("o0", { value: int(2) })], accesses: [access("read", "o0", "value"), access("write", "o0", "value")] },
  },
  {
    name: "update",
    input: records(["o0", "o1"], object("o0", { value: int(1) }), object("o1", { value: int(5) })),
    line: {
      returned: int(5), heap: [object("o0", { value: int(2) }), object("o1", { value: int(5) })],
      accesses: [access("read", "o0", "value"), access("write", "o0", "value"), access("read", "o1", "value")],
    },
  },
  {
    name: "swap",
    input: records(["o0", "o1"], object("o0", { value: MINUS_ZERO }), object("o1", { value: NOT_A_NUMBER })),
    line: {
      returned: NOT_A_NUMBER, heap: [object("o0", { value: NOT_A_NUMBER }), object("o1", { value: MINUS_ZERO })],
      accesses: [access("read", "o0", "value"), access("read", "o1", "value"), access("write", "o0", "value"), access("write", "o1", "value")],
    },
  },
  {
    name: "named",
    input: records(["o0", "o0"], object("o0", { constructor: int(10), then: int(1), toJSON: bool(false) })),
    line: {
      returned: int(12), heap: [object("o0", { constructor: int(12), then: int(2), toJSON: bool(true) })],
      accesses: [
        access("read", "o0", "then"), access("write", "o0", "then"), access("read", "o0", "toJSON"), access("write", "o0", "toJSON"),
        access("read", "o0", "constructor"), access("write", "o0", "constructor"),
      ],
    },
  },
];

test("the harness gives each input with objects its result, final heap and accesses", () => {
  for (const { name, input, line: expected } of RECORD_CASES) {
    assert.deepEqual(harness(RECORD_MODULE, name, [input]), [{ index: 0, ...expected, agree: true }], name);
  }
});

// Runs one function on one object with the field value: 3n.
const onOne = (body: string, more = "") => harness(
  `${more}\nexport function f(a) { ${body} }`, "f", [records(["o0"], object("o0", { value: int(3) }))],
)[0];
test("the harness prints the heap and the accesses also when the function throws", () => {
  assert.deepEqual(onOne("a.value = 1n; return a.value / 0n;"), {
    index: 0, threw: { name: "RangeError", message: "Division by zero" }, heap: [object("o0", { value: int(1) })],
    accesses: [access("write", "o0", "value"), access("read", "o0", "value")], agree: true,
  });
});

test("the harness makes ordinary objects with own writable data fields", () => {
  const body = `const d = Object.getOwnPropertyDescriptor(a, "value");
    return d.writable && d.enumerable && d.configurable && Object.getPrototypeOf(a) === Object.prototype;`;
  assert.deepEqual(onOne(body).returned, bool(true));
});

test("the harness notes every operation that is neither a read nor a write", () => {
  for (const body of [
    `"value" in a;`, `Object.keys(a);`, `Reflect.ownKeys(a);`, `delete a.other;`, `Object.getPrototypeOf(a);`, `Object.setPrototypeOf(a, Object.prototype);`,
    `Object.isExtensible(a);`, `Object.defineProperty(a, "value", { value: 3n });`, `Object.getOwnPropertyDescriptor(a, "value");`,
    `a[Symbol.iterator];`, `Object.preventExtensions(a);`,
  ]) {
    const { accesses } = onOne(`${body} return 0n;`);
    assert.ok(accesses.length > 0 && accesses.every((one: { operation: string }) => one.operation === "other"), body);
  }
  assert.deepEqual(onOne("return a.missing;").accesses, [access("read", "o0", "missing")]);
});

test("the harness says when its two runs differ, and shows a field that was added or removed", () => {
  assert.equal(onOne("a.value = count++; return 0n;", "let count = 0n;").agree, false);
  assert.equal(onOne("return count++;", "let count = 0n;").agree, false);
  assert.deepEqual(onOne("a.other = 1n; return 0n;").heap, [object("o0", { value: int(3), other: int(1) })]);
  assert.deepEqual(onOne("delete a.value; return 0n;").heap, [object("o0", {})]);
});

test("the harness takes the built-ins it needs before it calls the function", () => {
  const body = `Reflect.get = () => 0n; Reflect.set = () => true; Reflect.ownKeys = () => [];
    Reflect.getOwnPropertyDescriptor = () => undefined; Object.defineProperty = () => {}; globalThis.Proxy = function (t) { return t; };
    a.value = a.value + 1n; return a.value;`;
  assert.deepEqual(onOne(body), {
    index: 0, returned: int(4), heap: [object("o0", { value: int(4) })],
    accesses: [access("read", "o0", "value"), access("write", "o0", "value")], agree: true,
  });
});

test("an input without objects gets the line of a scalar target", () => {
  assert.deepEqual(harness("export function f(x) { return x; }", "f", [[int(1)]]), [{ index: 0, returned: int(1) }]);
});

test("an input of an unknown type gets no line, and the harness says why", () => {
  const folder = newFolder();
  writeWorkFolder(folder, Buffer.from(NUMBER_MODULE));
  const inputs = [[{ type: "symbol", value: "a" }], [int(1)]];
  const { stdout, stderr, status } = spawnSync(process.execPath, ["--import", CLOCK, join(folder, "harness.mjs")], {
    input: JSON.stringify({ schemaVersion: 1, export: "same", inputs }), encoding: "utf8", timeout: HANG_MS,
  });
  assert.match(stderr, /Unknown type of an input: symbol/);
  assert.deepEqual([status, JSON.parse(stdout)], [0, { index: 1, returned: int(1) }]);
});

test("the replay schema accepts replay.json and refuses other fields", () => {
  const validate = loadSchema("replay");
  const record = {
    schemaVersion: 2,
    executionIdentity: { image, moduleSha256: "0".repeat(64), harnessSha256: "0".repeat(64) },
    runs: [
      { input: [int(0)], returned: int(0), violates: "ensures[0]" },
      { input: [bool(true)], returned: { type: "other" }, violates: null },
      { input: [], threw: { name: "RangeError", message: "Division by zero" }, violates: "division-by-zero" },
      { input: [int(-1)], noResult: true, violates: null },
    ],
  };
  assert.equal(validate(record), null);
  const wrong = (run: object) => validate({ ...record, runs: [run] });
  assert.notEqual(wrong({ input: [], violates: null }), null);
  assert.notEqual(wrong({ input: [], noResult: true, returned: int(1), violates: null }), null);
  assert.notEqual(wrong({ input: [{ type: "bigint", value: "-0" }], noResult: true, violates: null }), null);
  assert.notEqual(wrong({ input: [], noResult: true, violates: null, extra: 1 }), null);
  assert.notEqual(validate({ ...record, extra: 1 }), null);
});
