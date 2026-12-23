// Writes the rule entries of semantics/qualification.json from the present rules, corpus and recorded
// runs: `node tests/qualify.ts`. It does not change the recorded runs, only tests/record.ts does, and it
// opens no gate. Set a gate to "open" by hand once every rule of its capability is qualified;
// tests/unit/qualification.test.ts refuses it before.
import { inputs, writeQualification } from "./unit/helpers/qualification.ts";

writeQualification(inputs());
