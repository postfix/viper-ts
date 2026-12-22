// Runs inside the replay container, next to module.mjs. What it prints is not
// trusted: the host validates each line.
import { writeSync } from "node:fs";
import { text } from "node:stream/consumers";
// Static, because import() would call an exported function named "then".
import * as module from "./module.mjs";

const decode = ({ type, value }) => (type === "bigint" ? BigInt(value) : value);

function encode(value) {
  if (typeof value === "bigint") return { type: "bigint", value: String(value) };
  if (typeof value === "boolean") return { type: "boolean", value };
  return { type: "other" };
}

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
for (const [index, args] of request.inputs.entries()) {
  let line;
  try {
    line = { index, returned: encode(module[request.export](...args.map(decode))) };
  } catch (error) {
    line = { index, threw: { name: String(error?.name), message: String(error?.message) } };
  }
  print(JSON.stringify(line));
}
