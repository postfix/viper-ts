// Waits for what a program writes or does. Such a wait must not outlive the work that runs the program: where the
// program could not be started, what is waited for never comes.
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { HANG_MS } from "./hang.ts";

// The timer of the system, taken before any test replaces it. The wait sleeps between its looks.
const realSetTimeout = globalThis.setTimeout;

// Returns when `condition` holds. Throws what `work` failed with, or says that it ended without the awaited.
export async function waitFor(condition: () => boolean, what: string, work: Promise<unknown> = new Promise(() => {})): Promise<void> {
  let over: (() => never) | undefined;
  work.then(
    (value) => (over = () => assert.fail(`ended before ${what}: ${inspect(value)}`)),
    (error) => (over = () => { throw error; }),
  );
  // Only a guard against a test that would never end.
  const deadline = Date.now() + HANG_MS;
  while (!condition()) {
    over?.();
    assert.ok(Date.now() < deadline, `timed out: ${what}`);
    await new Promise((resolve) => realSetTimeout(resolve, 10));
  }
}
