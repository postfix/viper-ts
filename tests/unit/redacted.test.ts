// The redacted report (evidence design "Redacted report", R-EVD-01).
import assert from "node:assert/strict";
import { test } from "node:test";
import { LABEL, redacted } from "../../src/evidence/redacted.ts";
import type { Receipt } from "../../src/evidence/receipt.ts";
import { loadSchema } from "../../src/json.ts";

const secret = "a".repeat(64);
const receipt = (): any => ({
  schemaVersion: 3, requestId: "request", status: "VIOLATION", reasonCode: "POSTCONDITION_VIOLATED",
  diagnostics: [{ message: "SECRET of /home/SECRET", span: null }],
  inputs: { projectPath: "SECRET", contractDigest: secret },
  confinement: { mode: "unconfined", mechanism: "SECRET" },
  toolchain: {
    frontend: "1", z3: { version: "4", sha256: "b".repeat(64), path: "SECRET" },
    containerEngine: { name: "podman", version: "5.0 /home/SECRET" }, other: "SECRET",
  },
  artifacts: [{ relativePath: "source/SECRET", sha256: secret, sizeBytes: 1 }],
  targets: [{
    target: { relativePath: "src/abs.ts", symbol: "abs", SECRET: 1 }, status: "VIOLATION",
    reasonCode: "POSTCONDITION_VIOLATED", claim: { preconditions: [{ text: "SECRET" }] },
    obligations: [{ id: "postcondition:0", kind: "postcondition", state: "REFUTED", sha256: secret, message: "SECRET" }],
    replay: { witness: "SECRET" },
  }, {
    target: { relativePath: "/home/SECRET/x.ts", symbol: "not SECRET" }, status: "UNSUPPORTED",
    reasonCode: "UNSUPPORTED_SYNTAX", obligations: [],
  }, { target: { relativePath: "../SECRET.ts", symbol: "f" }, status: "PROVED", reasonCode: null, obligations: [] }],
});

test("the report has the listed fields and nothing else of the receipt", () => {
  const value = redacted(receipt() as Receipt);
  const text = JSON.stringify(value);
  assert.doesNotMatch(text, new RegExp(`SECRET|${secret}`));
  assert.deepEqual([value.independentlyReproducible, value.label, value.confinement], [false, LABEL, "unconfined"]);
  assert.deepEqual(value.toolchain.containerEngine, { name: "podman" });
  assert.deepEqual(value.targets.map(({ file, symbol }) => [file, symbol]), [["src/abs.ts", "abs"], [null, null], [null, "f"]]);
  assert.deepEqual(value.targets[0]!.obligations, [{ id: "postcondition:0", kind: "postcondition", state: "REFUTED" }]);
  assert.equal(loadSchema("redacted-report")(JSON.parse(text)), null);
});

// The container program says its own version, and a text such as a host name can stand behind a `+` or `-`.
test("the version of the container program is written only when it has digits and dots", () => {
  const of = (version: string) => {
    const given = receipt();
    given.toolchain.containerEngine = { name: "podman", version };
    return redacted(given as Receipt).toolchain.containerEngine;
  };
  assert.deepEqual(of("5.4.2"), { name: "podman", version: "5.4.2" });
  for (const version of ["5.4.2+host-john", "5.4.2-rc1", "5.4.2~x"]) assert.deepEqual(of(version), { name: "podman" }, version);
});

test("the report says on which obligations Z3 gave up", () => {
  const given = receipt();
  given.targets[0].obligations = [{ id: "postcondition:0", kind: "postcondition", state: "UNKNOWN", gaveUp: true, diagnostic: "SECRET" }];
  const value = redacted(given as Receipt);
  assert.deepEqual(value.targets[0]!.obligations, [{ id: "postcondition:0", kind: "postcondition", state: "UNKNOWN", gaveUp: true }]);
  assert.equal(loadSchema("redacted-report")(JSON.parse(JSON.stringify(value))), null);
});

test("the label says that the names of the targets are kept", () => {
  assert.match(redacted(receipt() as Receipt).label, /The file and function names of the targets are kept\.$/);
});
