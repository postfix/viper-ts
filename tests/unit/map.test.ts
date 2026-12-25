// The node IDs of a program and its map (evidence design "Node IDs and the map").
import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256 } from "../../src/hash.ts";
import { loadSchema } from "../../src/json.ts";
import { emitPrecondition, emitProgram } from "../../src/silver/emit.ts";
import { MapBuilder, stripNodes } from "../../src/silver/map.ts";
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
});
