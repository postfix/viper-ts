// Writes the rule entries of semantics/qualification.json from the present rules, corpus and recorded
// runs: `node tests/qualify.ts`. It opens no gate. Set a gate to "open" by hand once every rule of its
// capability is qualified; tests/unit/qualification.test.ts refuses it before.
import { writeFileSync } from "node:fs";
import { entryOf, inputs } from "./unit/helpers/qualification.ts";

const found = inputs();
const rules = found.rules.map((rule) => entryOf(rule, found));
// One line for each rule, so that a change shows which rules it touched.
const { rules: _, ...head } = found.qualification;
const text = `${JSON.stringify(head, null, 1).slice(0, -2)},\n "rules": [\n${rules.map((rule) => JSON.stringify(rule)).join(",\n")}\n ]\n}\n`;
writeFileSync(new URL("../semantics/qualification.json", import.meta.url), text);
for (const { id, missing } of rules) if (missing.length > 0) console.log(`${id}: ${missing.join("; ")}`);
console.log(`${rules.filter((rule) => rule.qualified).length} of ${rules.length} rules qualified`);
