// The node IDs of a Viper program and the sidecar map from them to the source (evidence design "Node IDs and
// the map"). A node is a line: its ID stands in a comment at its end, so no line or column moves. This file
// loads nothing of the `typescript` package.
import { readFileSync } from "node:fs";
import type { SourcePosition } from "../evidence/receipt.ts";
import { sha256 } from "../hash.ts";

export const REASONS = [
  "field-declaration", "method-header", "non-null", "permission", "permission-return", "frame", "requires", "ensures",
  "invariant", "loop-line", "loop-structure", "access-check", "call-check", "assignment", "entry-value", "temporary",
  "declaration", "parameter-copy", "return", "branch", "block", "prelude", "vacuity-probe",
] as const;
export type Reason = (typeof REASONS)[number];

// Why a line is in the program. `generated` is a line that neither the source nor a clause writes; its span is
// that of what caused it.
export interface Origin { span: SourcePosition; origin: "source" | "contract" | "generated"; reason: Reason; clauseId?: string }

// What annotate needs of a program: its text, the origin of each line that gets a node, and the lines of its
// methods and functions.
export interface Mapped { text: string; lines: readonly (Origin | undefined)[]; headers: readonly { name: string; line: number }[] }

export interface MapFile {
  schemaVersion: 1;
  sources: { file: string; sha256: string }[];
  // "<source> <startByte> <endByte> <startUtf16> <endUtf16> <origin> <reason>[ <clauseId>]". A string is one value
  // of the JSON, so that a map stays within the limits on values.
  origins: string[];
  members: { name: string; node: string }[];
  // Node k of a program: "<line> <origin>[ <obligation ID>]...".
  programs: Record<string, string[]>;
}

export const SEMANTICS_FILES = [
  "semantics/bigint.vpr", "semantics/number.vpr", "semantics/string.vpr", "semantics/length.vpr", "semantics/tagged.vpr",
  "semantics/math.vpr",
  "semantics/bits.vpr", "semantics/bigint-shift.vpr", "semantics/power.vpr", "semantics/remainder.vpr",
  "semantics/builtins.vpr",
  "semantics/array.vpr", "semantics/index.vpr", "semantics/element.vpr", "semantics/element-tagged.vpr", "semantics/element-record.vpr", "semantics/quantifier.vpr",
] as const;
export const semanticsText = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const SEMANTICS_LINES = new Set(SEMANTICS_FILES.flatMap((file) => semanticsText(file).split("\n")));

export const PROGRAM_NAMES = ["program.vpr", "precondition.vpr"] as const;
export type ProgramName = (typeof PROGRAM_NAMES)[number];

const NODE = /\/\/@[0-9a-z]+$/gm;
export const stripNodes = (text: string) => text.replace(NODE, "");

const isDigitOrLetter = (byte: number) => (byte >= 48 && byte <= 57) || (byte >= 97 && byte <= 122);

// The bytes that the node comments add to a program.
export function commentBytes(bytes: Uint8Array): number {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let count = 0;
  for (let at = text.indexOf("//@"); at >= 0; at = text.indexOf("//@", at + 3)) {
    let end = at + 3;
    while (end < text.length && isDigitOrLetter(text[end]!)) end++;
    if (end > at + 3 && (end === text.length || text[end] === 10)) count += end - at;
  }
  return count;
}

export const nodeId = (program: ProgramName, k: number) => `${program}:${k.toString(36)}`;

interface Nodes { nodes: string[]; byLine: Map<number, number>; count: number }

// The node of the line, or else the next one: a block of semantics/ has its node on the empty line behind it.
function nodeAt({ byLine, count }: Nodes, line: number): number | undefined {
  for (let at = line; at <= count; at++) {
    const k = byLine.get(at);
    if (k !== undefined) return k;
  }
  return undefined;
}

export class MapBuilder {
  private readonly hashOf: (file: string) => string;
  private readonly sources = new Map<string, number>();
  private readonly origins = new Map<string, number>();
  private readonly members = new Map<string, string>();
  private readonly programs = new Map<ProgramName, Nodes>();

  constructor(hashOf: (file: string) => string) {
    this.hashOf = hashOf;
  }

  fromSemantics(line: string): boolean {
    return SEMANTICS_LINES.has(line);
  }

  private origin({ span, origin, reason, clauseId }: Origin): number {
    let source = this.sources.get(span.file);
    if (source === undefined) this.sources.set(span.file, (source = this.sources.size));
    const text = `${source} ${span.startByte} ${span.endByte} ${span.startUtf16} ${span.endUtf16} ${origin} ${reason}${
      clauseId === undefined ? "" : ` ${clauseId}`}`;
    let index = this.origins.get(text);
    if (index === undefined) this.origins.set(text, (index = this.origins.size));
    return index;
  }

  /** The text of the program with a node ID behind each line that has an origin. */
  add(name: ProgramName, program: Mapped, obligations: readonly { id: string; silverSpan: { startLine: number } }[]): string {
    const nodes: string[] = [];
    const byLine = new Map<number, number>();
    const lines = program.text.split("\n");
    for (const [i, line] of lines.entries()) {
      const origin = program.lines[i];
      if (!origin) {
        if (line !== "" && !this.fromSemantics(line)) throw new TypeError(`a line of ${name} has no origin: ${line}`);
        continue;
      }
      const k = nodes.length;
      byLine.set(i + 1, k);
      nodes.push(`${i + 1} ${this.origin(origin)}`);
      lines[i] = `${line}//@${k.toString(36)}`;
    }
    const found = { nodes, byLine, count: lines.length };
    this.programs.set(name, found);
    for (const { id, silverSpan: { startLine } } of obligations) {
      const k = nodeAt(found, startLine);
      if (k !== undefined) nodes[k] += ` ${id}`;
    }
    for (const header of program.headers) {
      const k = nodeAt(found, header.line);
      if (k !== undefined && !this.members.has(header.name)) this.members.set(header.name, nodeId(name, k));
    }
    return lines.join("\n");
  }

  // The node that stands for what begins on the line.
  nodeOf(name: ProgramName, line: number): string | undefined {
    const program = this.programs.get(name);
    const k = program && nodeAt(program, line);
    return k === undefined ? undefined : nodeId(name, k);
  }

  file(): MapFile {
    return {
      schemaVersion: 1,
      sources: [...this.sources.keys()].map((file) =>
        ({ file, sha256: (SEMANTICS_FILES as readonly string[]).includes(file) ? sha256(semanticsText(file)) : this.hashOf(file) })),
      origins: [...this.origins.keys()],
      members: [...this.members].map(([name, node]) => ({ name, node })),
      programs: Object.fromEntries(PROGRAM_NAMES.flatMap((name) => {
        const found = this.programs.get(name);
        return found ? [[name, found.nodes]] : [];
      })),
    };
  }
}

export interface MapCheck {
  map: MapFile;
  // The saved programs of the target.
  programs: ReadonlyMap<ProgramName, Uint8Array>;
  obligations: readonly { id: string; nodeId?: string; clauseId?: string; sourceSha256: string; silverSpan: { startLine: number } }[];
  // The saved bytes of a source file of the map, when the bundle has it.
  sourceOf: (file: string) => Uint8Array | undefined;
}

// Each saved file is hashed once, however many maps and sources name it.
const hashes = new WeakMap<Uint8Array, string>();
function hashOf(bytes: Uint8Array): string {
  let hash = hashes.get(bytes);
  if (hash === undefined) hashes.set(bytes, (hash = sha256(bytes)));
  return hash;
}

// What a map says must be what the other saved files say: its nodes, the obligations on them and its sources.
export function mapProblem({ map, programs, obligations, sourceOf }: MapCheck): string | null {
  const length = new Map<number, number>();
  // Each file is read once. A map of a run names none twice.
  const named = new Set<string>();
  for (const [i, { file, sha256: hash }] of map.sources.entries()) {
    if (named.has(file)) return `the map names the source ${file} twice`;
    named.add(file);
    const bytes = (SEMANTICS_FILES as readonly string[]).includes(file) ? Buffer.from(semanticsText(file)) : sourceOf(file);
    if (bytes === undefined) continue;
    if (hashOf(bytes) !== hash) return `the source ${file} is not the one of the map`;
    length.set(i, bytes.length);
  }
  const origins = map.origins.map((text) => {
    const [source, startByte, endByte, , , , , clauseId] = text.split(" ");
    return { source: Number(source), startByte: Number(startByte), endByte: Number(endByte), clauseId };
  });
  for (const { source, startByte, endByte } of origins) {
    if (map.sources[source] === undefined) return "an origin names no source";
    if (endByte < startByte || endByte > (length.get(source) ?? Infinity)) return "a span of the map is past its file";
  }
  // Each node is split once, and every obligation is looked up by its ID: a forged map can have a node with as
  // many IDs as its size allows.
  const split = (name: ProgramName) => (map.programs[name] ?? []).map((node) => node.split(" "));
  const nodesOf = { "program.vpr": split("program.vpr"), "precondition.vpr": split("precondition.vpr") };
  // Where program.vpr lists each ID, with the origin of that node.
  const placed = new Map<string, { k: number; origin: number }>();
  for (const name of PROGRAM_NAMES) {
    for (const [k, [, origin, ...ids]] of nodesOf[name].entries()) {
      const listed = new Set<string>();
      for (const id of ids) {
        if (listed.has(id)) return `a node of the map lists the obligation ${id} twice`;
        listed.add(id);
        if (name === "program.vpr") placed.set(id, { k, origin: Number(origin) });
      }
    }
  }
  const at = new Map(obligations.map((obligation) => [obligation.id, obligation]));
  for (const name of PROGRAM_NAMES) {
    const bytes = programs.get(name);
    if (bytes === undefined) continue;
    const nodes = nodesOf[name];
    let k = 0;
    // The line of the node before this one.
    let previous = 0;
    for (const [i, line] of Buffer.from(bytes).toString().split("\n").entries()) {
      const found = /\/\/@([0-9a-z]+)$/.exec(line);
      if (!found) continue;
      const [lineOf, origin, ...ids] = nodes[k] ?? [];
      if (found[1] !== k.toString(36) || Number(lineOf) !== i + 1) return `the nodes of ${name} are not those of the map`;
      if (origins[Number(origin)] === undefined) return "a node names no origin";
      for (const id of ids) {
        const obligation = at.get(id);
        const line = obligation?.silverSpan.startLine ?? 0;
        if (name !== "program.vpr" || obligation?.nodeId !== nodeId(name, k) || line > i + 1 || line <= previous) {
          return `the map puts the obligation ${id} on another line`;
        }
      }
      previous = i + 1;
      k++;
    }
    if (k !== nodes.length) return `the map has a node that ${name} lacks`;
  }
  for (const { id, nodeId: node, clauseId, sourceSha256 } of obligations) {
    const found = placed.get(id);
    if (found === undefined || node !== nodeId("program.vpr", found.k)) return `no node of the map has the obligation ${id}`;
    const origin = origins[found.origin]!;
    if (origin.clauseId !== undefined && clauseId !== undefined &&
      (origin.clauseId !== clauseId || map.sources[origin.source]!.sha256 !== sourceSha256)) {
      return `the origin of the obligation ${id} is of another clause or file`;
    }
  }
  return null;
}
