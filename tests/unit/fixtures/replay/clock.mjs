// Loaded before harness.mjs by a test that runs it without a container. No time limit of the harness passes with
// the computer's clock: a target says how much time it needs, and the limit of a round passes when that is more
// than the round gives. A target writes the number to the file $CLOCK_DIR/needs (-1: it never ends) and goes on
// when the file $CLOCK_DIR/go is there. Without CLOCK_DIR no limit passes at all.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

let armed = null;
globalThis.setTimeout = (pass, ms, ...args) => (armed = { ms, pass: () => pass(...args) });
globalThis.clearTimeout = (timer) => {
  if (timer === armed) armed = null;
};

function answer(dir) {
  let ms;
  try {
    ms = Number(readFileSync(join(dir, "needs"), "utf8"));
  } catch {
    return;
  }
  rmSync(join(dir, "needs"));
  if (ms >= 0 && (armed === null || ms <= armed.ms)) writeFileSync(join(dir, "go"), "");
  else if (armed !== null) armed.pass();
  // The last round has no limit of its own: the limit of the container ends the process, as here.
  else process.kill(process.pid, "SIGKILL");
}

// Not by stderr of the worker: what it writes can wait for its event loop, which does not turn while it waits.
const dir = process.env.CLOCK_DIR;
if (dir !== undefined) setInterval(answer, 2, dir).unref();
