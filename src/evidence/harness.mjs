// Runs inside the replay container, next to harness-worker.mjs, hooks.mjs and module.mjs. It runs the inputs
// in a worker, one after the other, and prints one line for each input that ends. What it prints is not
// trusted: the host validates each line.
import { writeSync } from "node:fs";
import { text } from "node:stream/consumers";
import { Worker } from "node:worker_threads";

// Each round gives an input that has no result yet more time, so that one without an end does not take the
// time of the others. The last round gives all that is left: the limit of the container ends it.
const ROUNDS = [250, 1000, 4000, Infinity];
// Of the worker. Without a limit of its own, a worker that fills the memory can end the whole container, and
// with it the inputs that are left.
const HEAP_MB = 256;

// Not process.stdout: for a pipe it queues, and a later input that never returns
// would keep the queued lines from the host.
function print(line) {
  for (let rest = Buffer.from(`${line}\n`); rest.length > 0; ) {
    try {
      rest = rest.subarray(writeSync(1, rest));
    } catch (error) {
      // A module that used process.stdout has made the pipe non-blocking.
      if (error.code !== "EAGAIN") throw error;
    }
  }
}

const request = JSON.parse(await text(process.stdin));

// The next message of the worker, undefined when it ends first, or null when `limit` milliseconds pass.
function next(worker, limit = Infinity) {
  return new Promise((resolve) => {
    let timer;
    const done = (value) => {
      clearTimeout(timer);
      worker.off("message", done);
      worker.off("exit", ended);
      resolve(value);
    };
    const ended = () => done(undefined);
    worker.on("message", done);
    worker.on("exit", ended);
    if (limit !== Infinity) timer = setTimeout(done, limit, null);
  });
}

// A new worker that has loaded the target. The time of an input starts only then, so that the start of a
// thread takes nothing from it.
async function start() {
  const worker = new Worker(new URL("./harness-worker.mjs", import.meta.url), {
    workerData: { export: request.export },
    execArgv: ["--import", new URL("./hooks.mjs", import.meta.url).href],
    resourceLimits: { maxOldGenerationSizeMb: HEAP_MB },
  });
  // An error also ends the worker. It is said on stderr, which the host does not read.
  worker.on("error", (error) => process.stderr.write(`${error?.message}\n`));
  if ((await next(worker)) === undefined) throw new Error("The target cannot be loaded");
  return worker;
}

let worker;
let open = request.inputs.map((_, index) => index);
for (const limit of ROUNDS) {
  const stopped = [];
  for (const index of open) {
    worker ??= await start();
    worker.postMessage(request.inputs[index]);
    const outcome = await next(worker, limit);
    if (outcome) {
      print(JSON.stringify({ index, ...outcome }));
      continue;
    }
    // Stopped at its limit, and it runs again in the next round. Or the worker ended by itself, for example
    // without memory, and the input does not run again.
    if (outcome === null) stopped.push(index);
    // Waited for, so that no two workers run: the other one would take its time.
    await worker.terminate();
    worker = undefined;
  }
  open = stopped;
}
await worker?.terminate();
