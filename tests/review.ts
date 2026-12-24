// Records independent reviews in corpus/manifest.json: `node tests/review.ts <reviews.json>`, where the
// file is a list of { id, claim, witness, right }. Only a case that is marked right gets a record, and
// the record holds the hash of the case as it is now, so run this on the content that the reviewer saw.
import { readFileSync, writeFileSync } from "node:fs";
import { reviewHash, treeHashes } from "./unit/helpers/content.ts";

const manifest = new URL("../corpus/manifest.json", import.meta.url);
const { cases, ...head } = JSON.parse(readFileSync(manifest, "utf8"));
const reviews: { id: string; claim: string; witness: string; right: boolean }[] = JSON.parse(readFileSync(process.argv[2]!, "utf8"));
const files = treeHashes();
for (const { id, claim, witness, right } of reviews) {
  const one = cases.find((c: { id: string }) => c.id === id);
  if (one === undefined) throw new Error(`no case ${id}`);
  if (right) one.review = { role: "independent reviewer", claim, witness, sha256: reviewHash(one, files) };
}
// One line for each case.
const lines = cases.map((one: object) => JSON.stringify(one)).join(",\n");
writeFileSync(manifest, `${JSON.stringify(head).slice(0, -1).replace(/^\{/, "{ ").replace(/,"/g, ', "').replace(/":/g, '": ')}, "cases": [\n${lines}\n] }\n`);
