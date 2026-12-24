// A reporter of the Node test runner for tests/record.ts: one JSON object with the counts of the run
// and the full names of the tests that passed, failed and were skipped. A todo test is in none of them.
import { relative } from "node:path";

interface Event {
  type: string;
  data: { name: string; nesting: number; file?: string; skip?: unknown; todo?: unknown; details?: { type?: string }; counts?: Record<string, number> };
}

export default async function* reporter(events: AsyncIterable<Event>) {
  const names = new Map<string, string[]>();
  const passedTests: { file: string; test: string }[] = [];
  const skippedTests: string[] = [];
  const failedTests: { file: string; test: string }[] = [];
  for await (const { type, data } of events) {
    const file = data.file === undefined ? undefined : relative(process.cwd(), data.file);
    if (type === "test:start") {
      const above = names.get(file!) ?? [];
      above[data.nesting] = data.name;
      names.set(file!, above);
    } else if ((type === "test:pass" || type === "test:fail") && data.details?.type !== "suite") {
      const full = [...names.get(file!)!.slice(0, data.nesting), data.name].join(" ");
      // A skip with no reason is `true` or an empty text.
      if (data.skip !== undefined) skippedTests.push(full);
      else if (data.todo === undefined) (type === "test:pass" ? passedTests : failedTests).push({ file: file!, test: full });
    } else if (type === "test:summary" && file === undefined) {
      // The summary of the whole run; each file has one of its own.
      const { tests, passed, failed, cancelled, skipped } = data.counts!;
      yield `${JSON.stringify({ tests, passed, failed: failed! + cancelled!, skipped, passedTests, skippedTests, failedTests })}\n`;
    }
  }
}
