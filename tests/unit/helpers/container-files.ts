// Until the container names the other files of its work folder, replay gives a receipt of profile m4 none, and
// such a receipt is refused. A test that verifies through the stand-in engine imports this first, and then
// verify.ts with import(). It does nothing once the container names files.
import { registerHooks } from "node:module";
import { replayInContainer as real } from "../../../src/evidence/container.ts";

export * from "../../../src/evidence/container.ts";

export const replayInContainer: typeof real = async (...args) => {
  const ran = await real(...args);
  if (ran.identity.files.length > 0) return ran;
  return { ...ran, identity: { ...ran.identity, files: [{ name: "modules.json", sha256: "0".repeat(64) }] } };
};

// Of this repository only: a test can run a copy of the program.
const verifier = new URL("../../../src/verify.ts", import.meta.url).href;
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "./evidence/container.ts" && context.parentURL === verifier
      ? { url: import.meta.url, shortCircuit: true }
      : next(specifier, context),
});
