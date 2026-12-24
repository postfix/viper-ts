// A small run for tests/unit/record.test.ts.
import { describe, test } from "node:test";

describe("group", () => {
  test("passes", () => {});
  test("skips", (t) => t.skip("not here"));
  test("is to do", { todo: true }, () => {});
  test("is to do and fails", { todo: "later" }, () => {
    throw new Error("expected");
  });
});
test("fails", () => {
  throw new Error("expected");
});
