// The node IDs of a program and its map (evidence design "Node IDs and the map").
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256 } from "../../src/hash.ts";
import { loadSchema } from "../../src/json.ts";
import { emitPrecondition, emitProgram } from "../../src/silver/emit.ts";
import { mapProblem, MapBuilder, semanticsText, stripNodes, type MapFile } from "../../src/silver/map.ts";
import { EXAMPLES, SOURCE } from "./fixtures/examples.ts";
import { lower } from "./fixtures/lowered.ts";

const LIMIT = { timeout: 600_000 };

test("every line of every program has a node with its origin, and no line or column moves", LIMIT, async () => {
  for (const fn of await lower(SOURCE, EXAMPLES)) {
    const program = emitProgram(fn);
    const precondition = emitPrecondition(fn);
    const map = new MapBuilder((file) => sha256(file));
    for (const [name, one, obligations] of [["program.vpr", program, program.obligations], ["precondition.vpr", precondition, []]] as const) {
      const text = map.add(name, one, obligations);
      assert.equal(stripNodes(text), one.text, fn.name);
      const nodes = map.file().programs[name]!;
      let node = 0;
      for (const [i, line] of text.split("\n").entries()) {
        const found = /\/\/@([0-9a-z]+)$/.exec(line);
        if (!found) continue;
        assert.equal(parseInt(found[1]!, 36), node, `${fn.name} ${name} line ${i + 1}`);
        assert.equal(Number(nodes[node]!.split(" ")[0]), i + 1);
        node++;
      }
      assert.equal(nodes.length, node);
      // Without a node are only empty lines and the lines of the two files in semantics/.
      const prelude = one.lines.map((origin, i) => ({ origin, i })).filter(({ origin }) => !origin);
      const lines = one.text.split("\n");
      for (const { i } of prelude) assert.ok(lines[i] === "" || map.fromSemantics(lines[i]!), `${fn.name} ${name}: ${lines[i]}`);
    }
    const file = map.file();
    assert.equal(loadSchema("map")(file), null, fn.name);
    // The node of each obligation names it.
    for (const { id, silverSpan } of program.obligations) {
      const node = map.nodeOf("program.vpr", silverSpan.startLine)!;
      const [, k] = node.split(":");
      assert.ok(file.programs["program.vpr"]![parseInt(k!, 36)]!.split(" ").slice(2).includes(id), `${fn.name} ${id}`);
    }
    for (const { name, node } of file.members) assert.ok(program.members.includes(name) || /^m\d+_/.test(name), `${name} ${node}`);
  }
});

test("a line has the span and the reason of what caused it", LIMIT, async () => {
  const [fn] = await lower(SOURCE, EXAMPLES.filter(({ symbol }) => symbol === "shadow"));
  const map = new MapBuilder((file) => sha256(file));
  const program = emitProgram(fn!);
  const text = map.add("program.vpr", program, program.obligations).split("\n");
  const { origins, sources, programs } = map.file();
  const of = (line: RegExp) => {
    const at = text.findIndex((one) => line.test(one));
    const node = programs["program.vpr"]!.find((one) => Number(one.split(" ")[0]) === at + 1)!;
    const [source, startByte, endByte, , , origin, reason, clauseId] = origins[Number(node.split(" ")[1])]!.split(" ");
    return { file: sources[Number(source)]!.file, span: [Number(startByte), Number(endByte)], origin, reason, clauseId };
  };
  assert.deepEqual([of(/^method/).reason, of(/^ {2}ensures/).reason, of(/^ {2}ensures/).clauseId], ["method-header", "ensures", "ensures[0]"]);
  assert.equal(of(/^ {2}ensures/).file, "contracts.json");
  assert.equal(of(/goto l_end/).reason, "return");
  assert.deepEqual([of(/:= v0_x/).reason, of(/:= v0_x/).origin], ["assignment", "source"]);
  const { startByte, endByte } = fn!.ensures[0]!.span;
  assert.deepEqual(of(/^ {2}ensures/).span, [startByte, endByte]);
  assert.deepEqual(map.file().members.map(({ name, node }) => [name, node.split(":")[0]]), program.headers.map(({ name }) => [name, "program.vpr"]));
});

test("a line with text and without an origin is refused", () => {
  const map = new MapBuilder((file) => sha256(file));
  assert.throws(() => map.add("program.vpr", { text: "var x: Int", lines: [], headers: [] }, []), /a line of program\.vpr has no origin/);
});

// Each rule of mapProblem with a map that breaks that rule alone.
test("a map that does not say what the other files say is refused, each rule by its own message", LIMIT, async () => {
  const [fn] = await lower(SOURCE, EXAMPLES.filter(({ symbol }) => symbol === "shadow"));
  const program = emitProgram(fn!);
  const precondition = emitPrecondition(fn!);
  const bytes = (file: string) => Buffer.alloc(10_000_000, file);
  const builder = new MapBuilder((file) => sha256(bytes(file)));
  const text = builder.add("program.vpr", program, program.obligations);
  const other = builder.add("precondition.vpr", precondition, []);
  const obligations = program.obligations.map((one) => ({
    id: one.id, ...(one.clauseId !== undefined && { clauseId: one.clauseId }), silverSpan: one.silverSpan,
    nodeId: builder.nodeOf("program.vpr", one.silverSpan.startLine)!,
    sourceSha256: sha256(bytes(one.clauseId !== undefined ? "contracts.json" : one.sourceSpan.file)),
  }));
  const given = {
    map: builder.file(), programs: new Map([["program.vpr", Buffer.from(text)], ["precondition.vpr", Buffer.from(other)]] as const),
    obligations, sourceOf: bytes,
  };
  assert.equal(mapProblem(given), null);
  const refused = (message: RegExp, edit: (value: { map: MapFile; obligations: typeof obligations }) => void) => {
    const value = structuredClone({ map: given.map, obligations });
    edit(value);
    assert.match(mapProblem({ ...given, ...value }) ?? "accepted", message, String(edit));
  };
  const nodes = (map: MapFile) => map.programs["program.vpr"]!;
  const post = obligations.find(({ id }) => id === "postcondition:0")!;
  const at = parseInt(post.nodeId.split(":")[1]!, 36);
  const free = nodes(given.map).findIndex((node, k) => k > 0 && node.split(" ").length === 2);
  const part = (map: MapFile, k: number, i: number, value: number) => {
    const parts = nodes(map)[k]!.split(" ");
    parts[i] = String(value);
    nodes(map)[k] = parts.join(" ");
  };
  refused(/names no source/, ({ map }) => map.origins.push("99 0 0 0 0 generated block"));
  refused(/past its file/, ({ map }) => map.origins.push("0 5 3 5 3 generated block"));
  refused(/nodes of program\.vpr are not/, ({ map }) => part(map, free, 0, 9999));
  refused(/names no origin/, ({ map }) => part(map, free, 1, 9999));
  // The ID and the line agree there, but an obligation is one of program.vpr.
  refused(/on another line/, (value) => {
    nodes(value.map)[at] = nodes(value.map)[at]!.replace(" postcondition:0", "");
    const parts = value.map.programs["precondition.vpr"]![0]!.split(" ");
    value.map.programs["precondition.vpr"]![0] += " postcondition:0";
    const listed = value.obligations.find(({ id }) => id === post.id)!;
    Object.assign(listed, { nodeId: "precondition.vpr:0", silverSpan: { ...listed.silverSpan, startLine: Number(parts[0]) } });
  });
  refused(/on another line/, (value) => void (value.obligations.find(({ id }) => id === post.id)!.nodeId = "program.vpr:0"));
  const line = Number(nodes(given.map)[at]!.split(" ")[0]);
  const moved = (startLine: number) => (value: { obligations: typeof obligations }) =>
    void (value.obligations.find(({ id }) => id === post.id)!.silverSpan.startLine = startLine);
  refused(/on another line/, moved(line + 1));
  refused(/on another line/, moved(Number(nodes(given.map)[at - 1]!.split(" ")[0])));
  refused(/no node of the map has/, ({ map }) => (nodes(map)[at] = nodes(map)[at]!.replace(" postcondition:0", "")));
  refused(/another clause or file/, (value) => void (value.obligations.find(({ id }) => id === post.id)!.sourceSha256 = "0".repeat(64)));
  // The number in the program itself.
  const renumbered = new Map(given.programs).set("program.vpr", Buffer.from(text.replace("//@1\n", "//@z\n")));
  assert.match(mapProblem({ ...given, programs: renumbered }) ?? "accepted", /nodes of program\.vpr are not/);
});

// A forged map can list one obligation as often as its size allows: the check must not take that times its size.
test("an ID listed twice on a node is refused, and the check reads each node once", (t) => {
  const obligation = (id: string) => ({ id, nodeId: "program.vpr:1", sourceSha256: "a".repeat(64), silverSpan: { startLine: 2 } });
  const check = (ids: string[]) => {
    // The node before the other one is as long, so that a look at it for each ID shows.
    const before = ids.map((_, i) => `p${i}`);
    const nodes = [["1 0", ...before].join(" "), ["2 0", ...ids].join(" ")];
    const map = { schemaVersion: 1 as const, sources: [], origins: ["0 0 0 0 0 generated block"], members: [], programs: { "program.vpr": nodes } };
    map.sources.push({ file: "src/abs.ts", sha256: "a".repeat(64) } as never);
    // The characters and elements that the check looks through.
    let work = 0;
    const { split } = String.prototype;
    const { includes } = Array.prototype;
    t.mock.method(String.prototype, "split", function (this: string, ...args: [string]) {
      work += this.length;
      return Reflect.apply(split, this, args);
    });
    // The runner refuses to mock a method of Array.prototype.
    Array.prototype.includes = function (this: unknown[], ...args: [unknown]) {
      work += this.length;
      return includes.apply(this, args);
    };
    const found = mapProblem({
      map, programs: new Map([["program.vpr", Buffer.from("a//@0\nb//@1\n")]]),
      obligations: [...before.map((id) => ({ ...obligation(id), nodeId: "program.vpr:0", silverSpan: { startLine: 1 } })),
        ...[...new Set(ids)].map(obligation)],
      sourceOf: () => undefined,
    });
    Array.prototype.includes = includes;
    t.mock.restoreAll();
    return { found, work, size: nodes.join("").length };
  };
  const twice = check(Array.from({ length: 2000 }, () => "a"));
  assert.match(twice.found ?? "accepted", /lists the obligation a twice/);
  const many = check(Array.from({ length: 2000 }, (_, i) => `o${i}`));
  assert.equal(many.found, null);
  for (const { work, size } of [twice, many]) assert.ok(work <= 4 * size, `${work} for ${size}`);
});

// A map of an honest run names each source once: a forged one must not make a file be read for each entry.
test("a map that names a source twice is refused", () => {
  for (const file of ["src/abs.ts", "semantics/bigint.vpr"]) {
    const source = { file, sha256: file === "src/abs.ts" ? "a".repeat(64) : sha256(semanticsText(file)) };
    const sources = [source, source];
    const map = { schemaVersion: 1 as const, sources, origins: [], members: [], programs: {} };
    assert.equal(mapProblem({ map, programs: new Map(), obligations: [], sourceOf: () => undefined }), `the map names the source ${file} twice`);
  }
});

test("a source that many maps name is hashed once", (t) => {
  const bytes = Buffer.from("x".repeat(1000));
  const map = {
    schemaVersion: 1 as const, sources: [{ file: "src/abs.ts", sha256: sha256(bytes) }],
    origins: [], members: [], programs: {},
  };
  const hash = Object.getPrototypeOf(createHash("sha256")) as { update: (data: unknown) => unknown };
  const { update } = hash;
  let times = 0;
  t.mock.method(hash, "update", function (this: unknown, data: unknown) {
    if (data === bytes) times++;
    return update.call(this, data);
  });
  for (let target = 0; target < 100; target++) {
    assert.equal(mapProblem({ map, programs: new Map(), obligations: [], sourceOf: () => bytes }), null);
  }
  assert.equal(times, 1);
});
