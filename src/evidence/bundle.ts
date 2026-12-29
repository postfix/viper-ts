// Writes and reads the proof bundle (design "Bundle"). A bundle is complete or does not exist.
import { lstatSync, renameSync } from "node:fs";
import { lstat, mkdir, mkdtemp, opendir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { linked } from "../frontend/links.ts";
import { sha256 } from "../hash.ts";
import { codeDigest } from "../toolchain.ts";
import { loadSchema, parseProjectJson, structureOf } from "../json.ts";
import { commentBytes, mapProblem, PROGRAM_NAMES, type MapFile } from "../silver/map.ts";
import { contractProblem, type ResolvedContract } from "./contract.ts";
import { invocationProblem, type InvocationFile } from "./invocations.ts";
import { containerInput, recordedStart } from "./container.ts";
import { interrupted, isInterrupted, onInterrupt } from "../process.ts";
import { contractDigestOf, RECEIPT_VERSION, validateReceipt, type Artifact, type Claim, type Receipt, type SourcePosition } from "./receipt.ts";

export interface Links {
  schemaVersion: 1;
  links: { path: string; target: string }[];
  unreadFiles: string[];
  unreadFolders: string[];
  outside?: string[];
  unsearchedLink?: string;
  absoluteBase?: string;
}

// What the source snapshot returns. All paths are relative to the folder that source/ stands for.
export interface SnapshotContents extends Omit<Links, "schemaVersion"> {
  projectPath: string;
  files: { path: string; bytes: Uint8Array; sha256: string }[];
}

export interface BundleContents {
  receipt: Omit<Receipt, "artifacts">;
  // Everything but receipt.json, links.json and source/, which the writer makes itself.
  files: { path: string; bytes: Uint8Array }[];
  source?: SnapshotContents;
}

export interface Bundle {
  receipt: Receipt;
  files: Map<string, Buffer>;
  // Saved source by its recorded path, without the suffix.
  source: Map<string, Buffer>;
  links?: Links;
}

export class BundleError extends Error {
  // "version": a bundle of receipt schema version 1, or one of another build that this one refuses.
  readonly reasonCode: "OUTPUT_EXISTS" | "EVIDENCE_WRITE_FAILED" | "bundle" | "version";
  constructor(reasonCode: BundleError["reasonCode"], message: string) {
    super(message);
    this.reasonCode = reasonCode;
  }
}

// Design limits "JSON files read from a bundle", which no other file of a run exceeds either,
// and "All files of a bundle together".
export const MAX_FILE_BYTES = 64 * 1024 * 1024;
// receipt.json holds the values of up to 100 targets, so it may be longer than the other files.
export const MAX_RECEIPT_BYTES = 200 * 1024 * 1024;
// What a bundle holds beside what version 3 adds: no run is refused for the map or the node IDs (evidence design
// "Limits"). The new files and the comments have their own room on top of it, and receipt.json too.
export const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
export const MAX_ADDED_RECEIPT_BYTES = 15 * 1024 * 1024;
const MAX_ALL_BYTES = 1792 * 1024 * 1024;
const MAX_PROGRAM_FILE_BYTES = 3 * MAX_FILE_BYTES;
const MAX_MAP_BYTES = 3 * MAX_FILE_BYTES;
// Design limits "Values of the JSON files" (see structureOf). Reading a file takes memory and time for each, and a
// bundle can come from another person. verify keeps receipt.json within its limit by what it admits.
export const MAX_RECEIPT_MARKS = 8_500_000;
export const MAX_FILE_MARKS = 16_000_000;
export const MAX_BUNDLE_MARKS = 120_000_000;
const MAX_MAP_MARKS = 20_000_000;
// What the files of a run may have beside receipt.json and the map.
export const MAX_CONTENT_MARKS = 72_000_000;
// Each name of a key that is new in its file costs several microseconds when the file is parsed, so the different
// names of each file are counted, and added up. Field names are at most 4,096 for each target and file, and verify
// cuts the counterexamples of failed proofs when the names would be too many.
export const MAX_KEY_NAMES = 3_000_000;
const SUFFIX = ".saved";
// Design limits "Paths in a bundle", because each parent folder of each path is kept in memory.
const MAX_FILES = 100_000;
const MAX_PATH_BYTES = 4096;
const MAX_PROJECT_PARTS = 100;
const MAX_PARTS = 500_000;
// Beside source/, a bundle has a few files for the run and at most eight for each of 100 targets.
const MAX_BUNDLE_FILES = MAX_FILES + 1000;

// Relative, with no empty, "." or ".." part: the same rule as "path" in the receipt schema.
const safe = (path: unknown): boolean => typeof path === "string" && /^(?![\s\S]*(^|\/)\.{0,2}(\/|$))[^\0\n]*$/.test(path);
const checkLinks = loadSchema("links");

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

const PROGRAM = /^targets\/\d+\/(program|precondition|probe)\.vpr$/;
const MAP = /^targets\/\d+\/map\.json$/;
// The files that version 3 adds, which have their own room.
export const isAdded = (path: string) => /^(invocations\.json|targets\/\d+\/(map|resolved-contract)\.json)$/.test(path);

export const maxBytesOf = (path: string) => (PROGRAM.test(path) ? MAX_PROGRAM_FILE_BYTES : MAP.test(path) ? MAX_MAP_BYTES : MAX_FILE_BYTES);

// What a file counts against the limits that there were before the map and the node IDs.
export const contentBytes = (path: string, bytes: Uint8Array) =>
  (isAdded(path) ? 0 : bytes.length - (PROGRAM.test(path) ? commentBytes(bytes) : 0));

// The writer and the reader apply the same limits, so that no bundle is written that cannot be read.
export function checkSizes(files: [string, number][], reasonCode: BundleError["reasonCode"], receipt = 0): void {
  if (files.some(([path, size]) => size > maxBytesOf(path)) || receipt > MAX_RECEIPT_BYTES) {
    throw new BundleError(reasonCode, "a file is over the size limit");
  }
  // A file that is no program and no map counts in full.
  const whole = files.reduce((sum, [path, size]) => sum + (PROGRAM.test(path) || isAdded(path) ? 0 : size), receipt);
  if (whole > MAX_TOTAL_BYTES + MAX_ADDED_RECEIPT_BYTES) {
    throw new BundleError(reasonCode, `the files together are over ${MAX_TOTAL_BYTES} bytes`);
  }
  if (files.reduce((sum, [, size]) => sum + size, receipt) > MAX_ALL_BYTES) {
    throw new BundleError(reasonCode, `the files together are over ${MAX_ALL_BYTES} bytes`);
  }
}

export function checkContent(files: [string, Uint8Array][], reasonCode: BundleError["reasonCode"], receipt: number): void {
  let total = receipt;
  for (const [path, bytes] of files) {
    const size = contentBytes(path, bytes);
    if (size > MAX_FILE_BYTES) throw new BundleError(reasonCode, "a file is over the size limit");
    total += size;
  }
  if (total > MAX_TOTAL_BYTES + MAX_ADDED_RECEIPT_BYTES) {
    throw new BundleError(reasonCode, `the files together are over ${MAX_TOTAL_BYTES} bytes`);
  }
}

// Counts the values of the JSON files of one bundle, each before it is parsed. The saved source is not parsed.
export function valueCounter(reasonCode: BundleError["reasonCode"]) {
  let total = 0;
  let named = 0;
  return (path: string, bytes: Uint8Array) => {
    if (!path.endsWith(".json") || path.startsWith("source/")) return;
    const names = new Set<string>();
    const { marks } = structureOf(bytes, names, MAX_KEY_NAMES - named);
    named += names.size;
    if (named > MAX_KEY_NAMES) throw new BundleError(reasonCode, "the JSON files have too many different keys");
    if (marks > (path === "receipt.json" ? MAX_RECEIPT_MARKS : MAP.test(path) ? MAX_MAP_MARKS : MAX_FILE_MARKS)) {
      throw new BundleError(reasonCode, `${path} has too many values`);
    }
    total += marks;
    if (total > MAX_BUNDLE_MARKS) throw new BundleError(reasonCode, "the JSON files have too many values together");
  };
}

// The writer and the reader count the paths before anything is built from them.
export function pathsProblem(projectPath: string | undefined, files: string[], links: Links): string | undefined {
  if (files.length > MAX_FILES) return "the saved files are over the limit";
  const sides = links.links.flatMap(({ path, target }) => [path, target]);
  let parts = 0;
  for (const paths of [files, sides, links.unreadFiles, links.unreadFolders, links.outside ?? []]) {
    for (const path of paths) {
      if (Buffer.byteLength(path) > MAX_PATH_BYTES) return "a path is over the length limit";
      parts += path.split("/").length;
      if (parts > MAX_PARTS) return "the parts of the paths are over the limit";
    }
  }
  if (projectPath === undefined) return undefined;
  // The length first, so that a huge text is not split.
  if (Buffer.byteLength(projectPath) > MAX_PATH_BYTES) return "projectPath is over the limit";
  const folders = projectPath.split("/");
  // A saved file has ".saved" behind its name, and writeBundle makes the folders of projectPath below source/.
  if (folders.length > MAX_PROJECT_PARTS || folders.some((part) => Buffer.byteLength(part) > 249)) {
    return "projectPath is over the limit";
  }
  return undefined;
}

function layOut({ receipt, files, source }: BundleContents): { receipt: Receipt; entries: BundleContents["files"] } {
  const reserved = (path: string) => /^(receipt\.json$|links\.json$|source(\/|$))/.test(path);
  const entries = files.map(({ path, bytes }) => {
    if (!safe(path) || reserved(path)) throw new Error(`not a path of a bundle file: ${JSON.stringify(path)}`);
    return { path, bytes };
  });
  if (source !== undefined) {
    const { outside, unsearchedLink, absoluteBase } = source;
    const links: Links = {
      schemaVersion: 1, links: source.links, unreadFiles: source.unreadFiles, unreadFolders: source.unreadFolders,
      ...(outside && { outside }), ...(unsearchedLink !== undefined && { unsearchedLink }),
      ...(absoluteBase !== undefined && { absoluteBase }),
    };
    const problem = checkLinks(links);
    if (problem !== null) throw new Error(problem);
    entries.push({ path: "links.json", bytes: Buffer.from(`${JSON.stringify(links, null, 2)}\n`) });
    const { projectPath } = receipt.inputs;
    if (projectPath !== undefined && projectPath !== source.projectPath) throw new Error("projectPath is not the snapshot's");
    const over = pathsProblem(source.projectPath, source.files.map(({ path }) => path), links);
    if (over !== undefined) throw new BundleError("EVIDENCE_WRITE_FAILED", over);
    for (const { path, bytes, sha256: recorded } of source.files) {
      if (!safe(path)) throw new Error(`not a source path: ${JSON.stringify(path)}`);
      if (sha256(bytes) !== recorded) throw new Error(`the snapshot's hash of ${path} is not the hash of its bytes`);
      entries.push({ path: `source/${path}${SUFFIX}`, bytes });
    }
  }
  checkSizes(entries.map(({ path, bytes }) => [path, bytes.length]), "EVIDENCE_WRITE_FAILED");
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  const artifacts = entries.map(({ path, bytes }): Artifact => ({
    relativePath: path,
    sha256: sha256(bytes),
    sizeBytes: bytes.length,
    mediaType: path.endsWith(".json") ? "application/json" : "text/plain",
  }));
  const complete = { ...receipt, artifacts };
  const problem = validateReceipt(complete);
  if (problem !== null) throw new Error(`invalid receipt: ${problem}`);
  return { receipt: complete, entries };
}

export async function writeBundle(out: string, contents: BundleContents): Promise<Receipt> {
  const target = resolve(out);
  // As with run(): after a signal nothing starts and the caller gets no answer, because the process is ending.
  const never = () => new Promise<never>(() => {});
  if (isInterrupted()) return never();
  let done: Promise<Receipt> | undefined;
  // The cleanup waits for the writer to stop, so that nothing is created after the folder is removed.
  const release = onInterrupt(async () => {
    await done?.catch(() => {});
  });
  const stopIfInterrupted = () => {
    if (isInterrupted()) throw new Error("interrupted");
  };
  const refuseExisting = () => {
    if (exists(target)) throw new BundleError("OUTPUT_EXISTS", `${target} exists`);
  };

  const write = async (): Promise<Receipt> => {
    const { receipt, entries } = layOut(contents);
    const text = Buffer.from(`${JSON.stringify(receipt, null, 2)}\n`);
    checkSizes(entries.map(({ path, bytes }) => [path, bytes.length]), "EVIDENCE_WRITE_FAILED", text.length);
    checkContent(entries.map(({ path, bytes }) => [path, bytes]), "EVIDENCE_WRITE_FAILED", text.length);
    entries.push({ path: "receipt.json", bytes: text });
    const count = valueCounter("EVIDENCE_WRITE_FAILED");
    for (const { path, bytes } of entries) count(path, bytes);
    let staging: string | undefined;
    try {
      await mkdir(dirname(target), { recursive: true });
      refuseExisting();
      // Next to the target, so that the rename stays on one file system. mkdtemp makes it private.
      staging = await mkdtemp(join(dirname(target), ".viper-ts-staging-"));
      for (const { path, bytes } of entries) {
        await mkdir(dirname(join(staging, path)), { recursive: true, mode: 0o700 });
        await writeFile(join(staging, path), bytes, { flag: "wx", mode: 0o600 });
        stopIfInterrupted();
      }
      // A signal that came with the last write is not delivered yet. Nothing asynchronous may follow up to the rename.
      if (await interrupted()) throw new Error("interrupted");
      // ponytail: rename replaces an empty folder made between these two lines; Node has no RENAME_NOREPLACE.
      refuseExisting();
      renameSync(staging, target);
      return receipt;
    } catch (error) {
      if (staging !== undefined) await rm(staging, { recursive: true, force: true });
      if (error instanceof BundleError) throw error;
      throw new BundleError("EVIDENCE_WRITE_FAILED", (error as Error).message);
    }
  };

  try {
    done = write();
    return await done;
  } finally {
    if (isInterrupted()) await never();
    release();
  }
}

// A name that is not UTF-8 would read like another one, and hide behind it.
const names = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
function decodeName(name: Buffer): string {
  try {
    return names.decode(name);
  } catch {
    throw new BundleError("bundle", `a name that is not UTF-8: ${JSON.stringify(name.toString())}`);
  }
}

// The size of every file below the folder. A link, a pipe or a device is refused and never followed,
// and so is a folder without a file, which no artifact names.
// A folder is read entry by entry, so that the listing stops at the limit however many names there are.
export async function filesBelow(
  folder: string, max = MAX_BUNDLE_FILES, prefix = "", found = new Map<string, number>(),
): Promise<Map<string, number>> {
  const folders: string[] = [];
  // The type of opendir does not know the "buffer" encoding, which gives each name as bytes.
  for await (const entry of await opendir(join(folder, prefix), { encoding: "buffer" as BufferEncoding })) {
    const path = prefix + decodeName(entry.name as unknown as Buffer);
    if (entry.isDirectory()) folders.push(path);
    else if (entry.isFile()) found.set(path, (await lstat(join(folder, path))).size);
    else throw new BundleError("bundle", `not a file or folder: ${path}`);
    // Every folder holds a file.
    if (found.size + folders.length > max) throw new BundleError("bundle", "the files are over the limit");
  }
  // After the folder is closed, so that a deep tree does not keep one open for each level.
  for (const path of folders) {
    const before = found.size;
    await filesBelow(folder, max, `${path}/`, found);
    if (found.size === before) throw new BundleError("bundle", `a folder without a file: ${path}`);
  }
  return found;
}

async function readSmall(path: string, max = MAX_FILE_BYTES): Promise<Buffer> {
  const stats = await lstat(path);
  if (!stats.isFile() || stats.size > max) throw new BundleError("bundle", `not a file within the size limit: ${path}`);
  return readFile(path);
}

// On a disk a link and its target have the same contents. A forged bundle could show the proof of one
// file as that of another, so all saved files with one real path must have the same bytes.
async function checkRealPaths(links: Links["links"], files: Map<string, Buffer>): Promise<void> {
  const absolute = (path: string) => (path === "." ? "/" : `/${path}`);
  const real = linked(links.map(({ path, target }) => [absolute(path), absolute(target)] as const));
  // A target is a real path, and a real path leads through no link.
  for (const { target } of links) {
    if (real(absolute(target)) !== absolute(target)) throw new BundleError("bundle", `a target that leads through a link: ${target}`);
  }
  const first = new Map<string, Buffer>();
  let count = 0;
  for (const [path, bytes] of files) {
    // A signal is handled from the event loop.
    if (++count % 1000 === 0) await turn();
    const at = real(absolute(path));
    const other = first.get(at);
    if (other === undefined) first.set(at, bytes);
    else if (!other.equals(bytes)) throw new BundleError("bundle", `not the bytes of the file that it links to: ${path}`);
  }
}

const checkResult = loadSchema("runner-result");

interface Asked { file?: unknown; symbol?: unknown; requires?: unknown; ensures?: unknown; effects?: unknown; invariants?: unknown }

// The line of each of the positions of a file, in one pass over its bytes: a source can have 64 MiB of line
// ends, so no list of them is made.
function linesOf(source: Buffer, positions: Iterable<number>): Map<number, number> {
  const sorted = [...new Set(positions)].sort((a, b) => a - b);
  const lines = new Map<number, number>();
  let line = 1;
  for (let at = 0, next = 0; next < sorted.length && at <= source.length; at++) {
    if (sorted[next] === at) lines.set(sorted[next++]!, line);
    const byte = source[at];
    // CR LF is one end, and U+2028 and U+2029 are E2 80 A8 and E2 80 A9.
    if (byte === 13 || (byte === 10 && source[at - 1] !== 13) ||
      (byte === 0xe2 && source[at + 1] === 0x80 && (source[at + 2] === 0xa8 || source[at + 2] === 0xa9))) line++;
  }
  return lines;
}

// Whether each loop of a claim starts in the saved source with its keyword, on the line that the claim says.
function loopsFit(invariants: NonNullable<Claim["invariants"]>, source: Buffer, lines: Map<number, number>): boolean {
  return invariants.every(({ loop: { startByte, endByte, startLine } }) => endByte <= source.length &&
    /^(while|for)(?![\w$])/.test(source.toString("latin1", startByte, startByte + 6)) && startLine === lines.get(startByte));
}

const NAME = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u;
const PART = /^[$\u200c\u200d\p{ID_Continue}]/u;
const PART_BEFORE = /[$\u200c\u200d\p{ID_Continue}]$/u;

// Whether the text of a declaration begins with the name, which a file can write with escapes.
function declaredAt(source: Buffer, { startByte, endByte }: SourcePosition, name: string): boolean {
  // Only what the name and the character behind it can need: an escape has at most ten bytes for a unit. The
  // bundle chooses the span, so the reader must not do work for all of it.
  const end = Math.min(endByte, startByte + 10 * (name.length + 1));
  const text = source.toString("utf8", startByte, end).replace(/\\u(?:\{([0-9a-fA-F]{1,6})\}|([0-9a-fA-F]{4}))/g,
    (escape, braced, four) => {
      const code = parseInt(braced ?? four, 16);
      return code > 0x10ffff ? escape : String.fromCodePoint(code);
    });
  return NAME.test(name) && text.startsWith(name) && !PART.test(text.slice(name.length)) &&
    !PART_BEFORE.test(source.toString("utf8", Math.max(0, startByte - 4), startByte));
}

// What the receipt says of a target must not contradict the other files. A receipt that judges targets judges
// each one that contracts.json asks for, so that no obligation of a request is left out with its target. A
// claim has the clauses and effects of the request, and PROVED the success that the runner reported.
async function checkTargets({ scope, targets, inputs }: Receipt, { files, source }: Bundle): Promise<void> {
  const parse = <T>(bytes: Buffer, validate: (value: unknown) => string | null) =>
    parseProjectJson<T>(bytes, { maxBytes: MAX_FILE_BYTES, validate });
  // A run that ended early can have saved a file that is not JSON. Nothing is compared with it then.
  if (scope !== "targets" && targets.every(({ claim }) => claim === undefined)) return;
  const contracts = files.get("contracts.json");
  const listed = contracts && (await parse<{ targets?: Asked[] } | null>(contracts, () => null))?.targets;
  const asked: Asked[] = Array.isArray(listed) ? listed : [];
  const names = ({ target }: Receipt["targets"][number], i: number) =>
    asked[i]?.file === target.relativePath && asked[i]?.symbol === target.symbol;
  if (scope === "targets" && !(asked.length === targets.length && targets.every(names))) {
    throw new BundleError("bundle", "the targets are not those of contracts.json");
  }
  // The saved name of a target's file, and the lines of the loops of each file.
  const savedPath = ({ target: { relativePath } }: Receipt["targets"][number]) =>
    inputs.projectPath === "." ? relativePath : `${inputs.projectPath}/${relativePath}`;
  const lines = new Map<string, Map<number, number>>();
  for (const [i, result] of targets.entries()) {
    const { status, claim, backend } = result;
    if (claim === undefined) continue;
    const texts = (clauses: { text: string }[]) => clauses.map(({ text }) => text);
    if (!names(result, i) || !isDeepStrictEqual(asked[i]!.requires, texts(claim.preconditions)) ||
      !isDeepStrictEqual(asked[i]!.ensures, texts(claim.postconditions))) {
      throw new BundleError("bundle", `the clauses of targets/${i} are not those of contracts.json`);
    }
    // The claim has the three strings of each effect of the request, numbered in their order.
    const effects = claim.effects.map(({ id: _, ...effect }) => effect);
    if (!isDeepStrictEqual(asked[i]!.effects, effects)) {
      throw new BundleError("bundle", `the effects of targets/${i} are not those of contracts.json`);
    }
    // Each constant is declared under its name at its place in a saved file of the run. Its value is what
    // `reproduce` checks, which reads the declaration with the compiler.
    for (const { name, file, span } of claim.constants ?? []) {
      const bytes = source.get(inputs.projectPath === "." ? file : `${inputs.projectPath}/${file}`);
      if (!bytes || span.endByte > bytes.length || !declaredAt(bytes, span, name)) {
        throw new BundleError("bundle", `the constants of targets/${i} are not those of the saved source`);
      }
    }
    const invariants = claim.invariants ?? [];
    const entries = invariants.map(({ loop: { startByte, endByte }, clauses }) => ({ loop: { startByte, endByte }, clauses: texts(clauses) }));
    if (!isDeepStrictEqual(asked[i]!.invariants ?? [], entries)) {
      throw new BundleError("bundle", `the invariants of targets/${i} are not those of contracts.json`);
    }
    if (invariants.length > 0) {
      const path = savedPath(result);
      const bytes = source.get(path);
      if (bytes && !lines.has(path)) {
        // The loops of all targets of the file.
        const starts = targets.filter((other) => other.claim && savedPath(other) === path)
          .flatMap((other) => other.claim!.invariants?.map(({ loop }) => loop.startByte) ?? []);
        lines.set(path, linesOf(bytes, starts));
      }
      if (!bytes || !loopsFit(invariants, bytes, lines.get(path)!)) {
        throw new BundleError("bundle", `the loops of targets/${i} are not those of the saved source`);
      }
    }
    if (status !== "PROVED") continue;
    // The receipt check has shown that a PROVED target has this file.
    const ran = await parse<{ outcome: string; checkedMembers: string[] }>(files.get(`targets/${i}/runner-result.json`)!, checkResult);
    if (ran.outcome !== "success" || !isDeepStrictEqual(ran.checkedMembers, backend!.observedMembers)) {
      throw new BundleError("bundle", `the runner-result.json of targets/${i} does not show the success that PROVED claims`);
    }
  }
}

const checkMap = loadSchema("map");
const checkResolved = loadSchema("resolved-contract");

// Every target with a claim has its map, and the map says of the programs, the obligations and the sources what
// the other files say.
async function checkMaps({ targets, inputs }: Receipt, { files, source }: Bundle): Promise<void> {
  for (const [i, { claim, obligations }] of targets.entries()) {
    if (claim === undefined) continue;
    const bytes = files.get(`targets/${i}/map.json`);
    if (!bytes) throw new BundleError("bundle", `targets/${i} has no map.json`);
    const map = await parseProjectJson<MapFile>(bytes, { maxBytes: MAX_MAP_BYTES, validate: checkMap });
    const programs = new Map(PROGRAM_NAMES.flatMap((name) => {
      const program = files.get(`targets/${i}/${name}`);
      return program ? [[name, program] as const] : [];
    }));
    const sourceOf = (file: string) => (file === "contracts.json" ? files.get(file)
      : source.get(inputs.projectPath === "." ? file : `${inputs.projectPath}/${file}`));
    const problem = mapProblem({ map, programs, obligations, sourceOf });
    if (problem !== null) throw new BundleError("bundle", `targets/${i}/map.json: ${problem}`);
    const contracts = files.get("contracts.json");
    const resolved = files.get(`targets/${i}/resolved-contract.json`);
    if (!resolved || !contracts) throw new BundleError("bundle", `targets/${i} has no resolved-contract.json`);
    const contract = await parseProjectJson<ResolvedContract>(resolved, { maxBytes: MAX_FILE_BYTES, validate: checkResolved });
    const { relativePath: file, symbol } = targets[i]!.target;
    const wrong = contractProblem(contract, { file, symbol }, claim, contractDigestOf(claim), contracts.length);
    if (wrong !== null) throw new BundleError("bundle", `targets/${i}/resolved-contract.json: ${wrong}`);
    await turn();
  }
}

const checkInvocations = loadSchema("invocations");
const MAX_INVOCATIONS_BYTES = 4 * 1024 * 1024;

const checkReplay = loadSchema("replay");
const ENGINES = ["podman", "docker"] as const;

// A container start is the one that replay makes with this image, and its input is the export and the inputs of
// replay.json, where that file has them all. So nothing else can stand there. A repeat does not compare the input.
async function containerProblem(
  { runs }: InvocationFile, { toolchain }: Receipt, files: ReadonlyMap<string, Buffer>,
): Promise<string | null> {
  // invocationProblem has refused a second one of a target.
  for (const { target, tool, ...given } of runs) {
    if (tool !== "container") continue;
    const what = `the container of target ${target}`;
    const { replayImage } = toolchain;
    const environment = Object.keys(given.environment);
    const made = replayImage !== undefined && ENGINES.some((name) => {
      const env = Object.fromEntries(environment.map((key) => [key, ""]));
      const start = recordedStart({ name, version: "", path: "", env }, replayImage, given.export ?? "");
      const { inputSha256: _, ...said } = given;
      return isDeepStrictEqual(said, start);
    });
    if (!made) return `${what} was not started as replay starts one`;
    const saved = files.get(`targets/${target}/replay.json`);
    if (!saved) continue;
    const record = await parseProjectJson<{ cut?: true; runs: { input: unknown }[] }>(saved, { maxBytes: MAX_FILE_BYTES, validate: checkReplay });
    if (!record.cut && given.inputSha256 !== sha256(containerInput(given.export!, record.runs.map(({ input }) => input)))) {
      return `inputSha256 of ${what} is not that of the inputs in replay.json`;
    }
    await turn();
  }
  return null;
}

// A bundle of a run that started the prover says with what, and each proof was given the saved program.
async function checkStarts({ receipt, files }: Bundle): Promise<void> {
  const bytes = files.get("invocations.json");
  if (!bytes) {
    if ([...files.keys()].some((path) => /^targets\/\d+\/(precondition-|probe-)?log\.txt$/.test(path))) {
      throw new BundleError("bundle", "there is a log of the runner and no invocations.json");
    }
    return;
  }
  const invocations = await parseProjectJson<InvocationFile>(bytes, { maxBytes: MAX_INVOCATIONS_BYTES, validate: checkInvocations });
  // Those of the receipt, which readBundle has compared with each file: a program is not hashed for each start.
  const hashes = new Map(receipt.artifacts.map((one) => [one.relativePath, one.sha256]));
  const problem = invocationProblem(invocations, receipt, (path) => (files.has(path) ? hashes.get(path) : undefined)) ??
    await containerProblem(invocations, receipt, files);
  if (problem !== null) throw new BundleError("bundle", `invocations.json: ${problem}`);
}

// The bundle can come from another person: nothing in it is used before every path and hash is checked.
export async function readBundle(folder: string): Promise<Bundle> {
  try {
    const found = await filesBelow(folder);
    // Before any file is read. Each file's own limit is checked when it is read.
    const receiptSize = found.get("receipt.json");
    if (!found.delete("receipt.json")) throw new BundleError("bundle", "no receipt.json");
    checkSizes([...found].map(([path, size]) => [path, Math.min(size, maxBytesOf(path))]), "bundle", Math.min(receiptSize!, MAX_RECEIPT_BYTES));
    let older = false;
    let made: Partial<Receipt> | null | undefined;
    // Another build can have written texts and forms of a receipt that this one does not: what the check of
    // the receipt refuses then says nothing about the evidence.
    const refused = async (error: unknown): Promise<never> => {
      const digest = made?.toolchain?.codeDigest;
      if (digest === undefined || digest === await codeDigest()) throw error;
      throw new BundleError("version", `the bundle (receipt version ${made!.schemaVersion}) was made by another build of Viper-TS, ` +
        "and this build cannot check it: run `viper-ts reproduce` with the build that made it, or `viper-ts verify` on the project again");
    };
    const count = valueCounter("bundle");
    const text = await readSmall(join(folder, "receipt.json"), MAX_RECEIPT_BYTES);
    count("receipt.json", text);
    const receipt = await parseProjectJson<Receipt>(text, {
      maxBytes: MAX_RECEIPT_BYTES,
      validate: (value) => {
        made = value as Partial<Receipt> | null;
        older = (value as { schemaVersion?: unknown } | null)?.schemaVersion === 1;
        return validateReceipt(value);
      },
    }).catch((error: unknown) => {
      if (!older) return refused(error);
      throw new BundleError("version", `the bundle has receipt schema version 1 and this version of Viper-TS reads versions 2 to ${
        RECEIPT_VERSION}: repeat it with the version that made it`);
    });
    const bundle: Bundle = { receipt, files: new Map(), source: new Map() };
    for (const { relativePath, sha256: hash, sizeBytes } of receipt.artifacts) {
      if (!found.delete(relativePath)) throw new BundleError("bundle", `missing: ${relativePath}`);
      const bytes = await readSmall(join(folder, relativePath), maxBytesOf(relativePath));
      if (bytes.length !== sizeBytes || sha256(bytes) !== hash) throw new BundleError("bundle", `changed: ${relativePath}`);
      count(relativePath, bytes);
      if (relativePath === "links.json") {
        bundle.links = await parseProjectJson<Links>(bytes, { maxBytes: MAX_FILE_BYTES, validate: checkLinks });
      } else if (relativePath.startsWith("source/")) {
        const name = relativePath.slice("source/".length, -SUFFIX.length);
        if (!safe(name)) throw new BundleError("bundle", `not a saved source file: ${relativePath}`);
        bundle.source.set(name, bytes);
      } else {
        bundle.files.set(relativePath, bytes);
      }
    }
    if (found.size > 0) throw new BundleError("bundle", `not listed in the receipt: ${[...found.keys()][0]}`);
    const over = pathsProblem(receipt.inputs.projectPath, [...bundle.source.keys()],
      bundle.links ?? { schemaVersion: 1, links: [], unreadFiles: [], unreadFolders: [] });
    if (over !== undefined) throw new BundleError("bundle", over);
    const saved = [...bundle.source].map(([name, bytes]): [string, Buffer] => [`source/${name}`, bytes]);
    checkContent([...bundle.files, ...saved], "bundle", text.length);
    if (bundle.links) await checkRealPaths(bundle.links.links, bundle.source);
    await checkTargets(receipt, bundle);
    if (receipt.schemaVersion !== 2) {
      await checkMaps(receipt, bundle);
      await checkStarts(bundle);
    }
    return bundle;
  } catch (error) {
    if (error instanceof BundleError) throw error;
    throw new BundleError("bundle", (error as Error).message);
  }
}
