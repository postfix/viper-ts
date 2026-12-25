// Runs in the worker before module.mjs is loaded. It gives Node the table of modules.json: which file a path
// in another one means. Every other path of a file of the project is refused.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

const folder = new URL(".", import.meta.url).href;
const links = new Map(JSON.parse(readFileSync(new URL("modules.json", import.meta.url), "utf8"))
  .map(([from, specifier, to]) => [JSON.stringify([from, specifier]), to]));
// The files with code of the project. The others are of the harness.
const PROJECT = /^(module|m[1-9][0-9]*)\.mjs$/;

registerHooks({
  resolve(specifier, context, next) {
    const { parentURL } = context;
    const from = parentURL?.startsWith(folder) ? parentURL.slice(folder.length) : "";
    // Node's own modules are no files of the project, and the module of the test run of replay reads them. The
    // check of the compiled JavaScript refuses every file of a project that names one.
    if (!PROJECT.test(from) || specifier.startsWith("node:")) return next(specifier, context);
    const to = links.get(JSON.stringify([from, specifier]));
    if (to === undefined) throw new Error(`${from} imports a path that is not in the table: ${specifier}`);
    return { url: new URL(to, folder).href, format: "module", shortCircuit: true };
  },
});
