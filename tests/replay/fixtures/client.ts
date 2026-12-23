// Stands for Viper-TS in the signal tests: one replay that never ends on its own.
import { readFileSync } from "node:fs";
import { replayInContainer } from "../../../src/evidence/container.ts";

const [engine, image, folder, timeoutMs, name, called] = JSON.parse(process.argv[2]);
const module = readFileSync(new URL(`${name}.mjs`, import.meta.url));
const inputs = [called === "mixed" ? [{ type: "bigint" as const, value: "9" }] : []];
const result = await replayInContainer(engine, image, { folder, module, export: called, inputs, timeoutMs });
process.stdout.write(JSON.stringify(result.outcomes));
