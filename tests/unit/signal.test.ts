import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { sendSignal } from "../../src/signal.ts";

// A recorder stands in for process.kill(): none of these numbers ever reaches the system.
test("a signal goes only to an ID that is an integer greater than 1", (t) => {
  const sent: [number, unknown][] = [];
  const recorder = t.mock.method(process, "kill", (id: number, name: unknown) => (sent.push([id, name]), true));
  assert.equal(process.kill, recorder);
  for (const id of [undefined, 0, 1, -1, -4242, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    for (const group of [false, true]) assert.equal(sendSignal(id, "SIGKILL", group), false, `${id} ${group}`);
  }
  assert.deepEqual(sent, []);
  assert.equal(sendSignal(2, "SIGTERM"), true);
  assert.equal(sendSignal(4242, "SIGKILL", true), true);
  assert.deepEqual(sent, [[2, "SIGTERM"], [-4242, "SIGKILL"]]);
});

test("nothing else in src calls process.kill", () => {
  const src = new URL("../../src/", import.meta.url);
  const calling = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts") && /process\.kill\([^)]/.test(readFileSync(new URL(path, src), "utf8")));
  assert.deepEqual(calling, ["signal.ts"]);
});
