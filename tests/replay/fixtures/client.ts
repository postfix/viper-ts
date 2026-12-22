// Stands for Viper-TS in the signal tests: one replay that never ends on its own.
import { readFileSync } from "node:fs";
import { replayInContainer } from "../../../src/evidence/container.ts";

const [engine, image, folder, timeoutMs] = JSON.parse(process.argv[2]);
const module = readFileSync(new URL("calls.mjs", import.meta.url));
const inputs = [[{ type: "bigint" as const, value: "9" }]];
await replayInContainer(engine, image, { folder, module, export: "mixed", inputs, timeoutMs });
process.stdout.write("the replay ended\n");
