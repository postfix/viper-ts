// The redacted report of a bundle (evidence design "Redacted report", R-EVD-01): what can be passed on without
// the source. It is built field by field: no object of the receipt is copied whole, and it has no hash of project
// content, with which a reader could confirm a guess of that content.
import type { Receipt } from "./receipt.ts";

export const LABEL =
  "REDACTED: not independently reproducible. The source, the contract and other inputs that reproduce needs are left out. " +
  "The file and function names of the targets are kept.";

const OMITTED = [
  "source", "contracts", "witnesses", "programs", "maps", "logs", "results", "clause texts", "input values",
  "diagnostic messages", "assumption texts",
];

// A path that stays in the project, so that no path of the computer is written.
const relative = (file: string) => file.split("/").every((part) => !["", ".", ".."].includes(part));
const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*$/u;
// The container program says its own version, and a text behind it can name its computer: only a number is written.
const VERSION = /^[0-9.]+$/;

function toolchain(of: Receipt["toolchain"]) {
  const tool = (used?: { version: string; sha256: string }) => used && { version: used.version, sha256: used.sha256 };
  const { containerEngine: engine } = of;
  return {
    frontend: of.frontend, parser: tool(of.parser), compiler: tool(of.compiler), node: tool(of.node), jvm: tool(of.jvm),
    runner: tool(of.runner), z3: tool(of.z3), silicon: of.silicon, silver: of.silver, replayImage: of.replayImage,
    containerEngine: engine && { name: engine.name, ...(VERSION.test(engine.version) && { version: engine.version }) },
    semanticsDigest: of.semanticsDigest,
    codeDigest: of.codeDigest,
  };
}

export function redacted({ requestId, status, confinement, toolchain: used, targets }: Receipt) {
  return {
    schemaVersion: 1,
    kind: "redacted-report",
    independentlyReproducible: false,
    label: LABEL,
    omitted: OMITTED,
    requestId,
    status,
    // Without the text of the mechanism.
    ...(confinement && { confinement: confinement.mode }),
    toolchain: toolchain(used),
    targets: targets.map(({ target, status: of, reasonCode, obligations, caveats }) => ({
      file: relative(target.relativePath) ? target.relativePath : null,
      symbol: IDENTIFIER.test(target.symbol) ? target.symbol : null,
      status: of,
      reasonCode,
      // Without the positions, so that a PROVED target that is marked does not read as a plain one.
      ...(caveats && { caveats: caveats.map(({ code, clauseId, callee, places }) => ({
        code, ...(clauseId !== undefined && { clauseId }), ...(callee !== undefined && { callee }),
        ...(places !== undefined && { places }),
      })) }),
      obligations: obligations.map(({ id, kind, state, gaveUp }) => ({ id, kind, state, ...(gaveUp && { gaveUp }) })),
    })),
  };
}
