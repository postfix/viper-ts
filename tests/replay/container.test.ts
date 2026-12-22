import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { probeReplay, replayInContainer, type ReplayRequest, type Value } from "../../src/evidence/container.ts";
import { loadSchema } from "../../src/json.ts";
import type { HostEnvironment } from "../../src/process.ts";
import { checkContainerEngine, type HostConfig } from "../../src/toolchain.ts";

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

async function replay(module: string, name: string, inputs: Value[][] = [[]], more: Partial<ReplayRequest> = {}, from = image) {
  const folder = newFolder();
  const request = { folder, module: fixture(module), export: name, inputs, timeoutMs: LIMIT, ...more };
  const result = await replayInContainer(engine, from, request);
  assert.deepEqual(await all(folder), [], "a container is left");
  return { ...result, folder };
}

// What a probe found, from the message of the error that it threw.
async function probe(name: string) {
  const { outcomes, failure } = await replay("probe", name);
  assert.equal(failure, null);
  const outcome = outcomes[0]!;
  assert.ok("threw" in outcome, JSON.stringify(outcome));
  return JSON.parse(outcome.threw.message);
}

describe("replay container", { concurrency: 2 }, () => {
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
    });
    assert.deepEqual(readdirSync(result.folder).sort(), ["harness.mjs", "module.mjs", "package.json"]);
    assert.equal(statSync(result.folder).mode & 0o777, 0o755);
    for (const name of readdirSync(result.folder)) assert.equal(statSync(join(result.folder, name)).mode & 0o777, 0o644);
  });

  slow("boolean values pass both ways", async () => {
    const { outcomes } = await replay("calls", "not", [[bool(true)], [bool(false)]]);
    assert.deepEqual(outcomes, [{ returned: bool(false) }, { returned: bool(true) }]);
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
    // A slow machine may not even reach the first input within 30 seconds.
    if (outcomes[0] !== null) assert.deepEqual(outcomes[0], returned(1));
    assert.deepEqual(outcomes.slice(1), [null, null]);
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
    assert.deepEqual(Object.keys(env).filter((name) => !own.includes(name)), []);
    assert.notEqual(env.HOME, homedir());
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
    const { outcomes, failure } = await replay("probe", "memory", [[int(4)], [int(100)], [int(1)]]);
    assert.deepEqual(outcomes, [returned(4), null, null]);
    assert.equal(failure, "exit");
  });

  slow("the probe of an available engine finds nothing and leaves nothing", async () => {
    const temporary = join(root, "probe-tmp");
    mkdirSync(temporary);
    const before = process.env.TMPDIR;
    process.env.TMPDIR = temporary;
    // The folder is made before the first wait, so the variable can be restored here.
    const probed = probeReplay(engine, image, LIMIT);
    process.env.TMPDIR = before;
    assert.equal(readdirSync(temporary).length, 1);
    assert.equal(await probed, undefined);
    assert.deepEqual(readdirSync(temporary), []);
    assert.deepEqual(await all(temporary), []);
  });

  slow("a missing image and a failed test run are reported", async () => {
    assert.equal(await probeReplay(engine, noImage, LIMIT), "image_missing");
    // No container starts within a millisecond.
    assert.equal(await probeReplay(engine, image, 1), "test_run_failed");
  });

  slow("a replay does not download a missing image", async () => {
    const { outcomes, failure } = await replay("calls", "abs", [[int(1)]], {}, noImage);
    assert.deepEqual(outcomes, [null]);
    assert.equal(failure, "exit");
  });

  const client = (folder: string, timeoutMs: number, through = engine) =>
    spawn(
      process.execPath,
      [new URL("fixtures/client.ts", import.meta.url).pathname, JSON.stringify([through, image, folder, timeoutMs])],
      { stdio: ["ignore", "inherit", "inherit"] },
    );
  const running = (folder: string) => until("the container runs", LIMIT, async () => (await containersIn(folder))[0]);
  const ended = (child: ReturnType<typeof client>) =>
    new Promise<number | string | null>((resolve) => child.on("exit", (code, signal) => resolve(code ?? signal)));

  slow("SIGTERM stops the client, removes the container by its name once and waits for that", async () => {
    const state = mkdtempSync(join(root, "stand-in-"));
    const path = new URL("fixtures/engine.sh", import.meta.url).pathname;
    const log = () => (existsSync(join(state, "log")) ? readFileSync(join(state, "log"), "utf8") : "");
    const child = client(newFolder(), LIMIT, { ...engine, name: "podman", path, env: { STATE: state } });
    const exit = ended(child);
    const name = await until("the client runs", LIMIT, async () => /^run (viper-ts-[0-9a-f-]+)\n/.exec(log())?.[1]);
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

  slow("after SIGKILL of Viper-TS and the engine client the container ends by itself", async () => {
    const folder = newFolder();
    // The limit inside is then 130 seconds.
    const child = client(folder, 120_000);
    const exit = ended(child);
    const name = await running(folder);
    assert.match(await command("inspect", "--format", "{{json .Config.Cmd}}", name), /"--signal=KILL","130",/);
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
    await until("the container is gone", LIMIT, async () => ((await all(folder)).length === 0 ? true : undefined));
  });
});

test("the replay schema accepts replay.json and refuses other fields", () => {
  const validate = loadSchema("replay");
  const record = {
    schemaVersion: 1,
    executionIdentity: { image, moduleSha256: "0".repeat(64) },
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
