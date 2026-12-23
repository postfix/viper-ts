// A small run for tests/unit/record.test.ts.
import { describe, test } from "node:test";

describe("group", () => {
  test("passes", () => {});
  test("skips", (t) => t.skip("not here"));
});
test("fails", () => {
  throw new Error("expected");
});
