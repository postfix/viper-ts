// Waits for what a program writes or does. Such a wait must not outlive the work that runs the program: where the
// program could not be started, what is waited for never comes.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { subscribe } from "node:diagnostics_channel";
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

// Every program that this process starts from here on, and whether it has emitted "close". The listener is the
// first of each, so what run() does at "close" has been done too when a test sees the program as ended.
const programs = new Map<ChildProcess, boolean>();
subscribe("child_process", (message) => {
  const child = (message as { process: ChildProcess }).process;
  programs.set(child, false);
  child.once("close", () => programs.set(child, true));
});

// Whether the program with this ID was started here and has ended.
export const hasEnded = (pid: number): boolean => [...programs].some(([child, ended]) => child.pid === pid && ended);

// Returns when every program that this process started has ended. To be called before the mock clock is enabled
// again: a program that a test does not wait for, such as a last `inspect` of the container engine, clears its
// time limits when it ends, and with a new clock by then, that clearTimeout removes another timer of the new one.
export async function programsEnded(): Promise<void> {
  // One that could not be started has no ID and never emits "close".
  await waitFor(() => [...programs].every(([child, ended]) => ended || child.pid === undefined), "the programs that were started have ended");
}
