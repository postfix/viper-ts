// The files that are hardest for the search for a hiding directive, of about `length` units each, and what it
// finds in them. Run by itself, it searches files of the given length and prints what it found in each.
import { hidingDirective } from "../../../../src/frontend/project.ts";

export function longFiles(length: number) {
  const long = (part: string) => part.repeat(Math.ceil(length / part.length));
  return [
    [long("\n"), undefined], [long("/"), undefined], [long(" "), undefined], [long("*"), undefined],
    [`x${long("    @ts-ignore")}`, undefined], [`x${long("@ts-ignore ")}`, undefined], [`x${long(" ")}@ts-ignore`, undefined],
    [`${long("\n")}@ts-ignore`, "ignore"], [`x${long("/")}@ts-nocheck`, "nocheck"],
  ] as const;
}

if (import.meta.main) {
  console.log(JSON.stringify(longFiles(Number(process.argv[2])).map(([text]) => hidingDirective(text) ?? null)));
}
