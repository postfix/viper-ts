import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Ajv } from 'ajv';
import { API } from 'typescript/async';
import { sha256 } from '../../src/hash.ts';
import { SnapshotError, SourceSnapshot } from '../../src/frontend/snapshot.ts';

const LIB = join(import.meta.dirname, '../../node_modules/@typescript/typescript-linux-x64/lib');

// A project in <dir>/app, so that <dir> is a parent folder of the project.
function project(t: TestContext, files: Record<string, string | Uint8Array>) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'viper-ts-snapshot-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (path: string) => join(dir, path);
  const write = (path: string, content: string | Uint8Array) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), content);
  };
  const link = (path: string, target: string) => {
    mkdirSync(dirname(at(path)), { recursive: true });
    symlinkSync(target, at(path));
  };
  mkdirSync(at('app'));
  for (const [path, content] of Object.entries(files)) write(path, content);
  const snapshot = new SourceSnapshot(at('app'), LIB);
  // The callbacks are typed to also allow sentinels; the snapshot always gives functions.
  const fs = snapshot.callbacks as { [K in keyof typeof snapshot.callbacks]: (path: any) => any };
  return { dir, at, write, link, snapshot, fs };
}

const reason = (code: string) => (error: unknown) => error instanceof SnapshotError && error.reasonCode === code;

test('keeps the exact bytes and hash, reads once and serves the saved text', (t) => {
  const bytes = Buffer.from('\uFEFFconst s = "é";\r\n');
  const p = project(t, { 'app/a.ts': bytes });
  assert.equal(p.fs.readFile(p.at('app/a.ts')), 'const s = "é";\r\n');
  p.write('app/a.ts', 'changed');
  assert.equal(p.fs.readFile(p.at('app/a.ts')), 'const s = "é";\r\n');
  assert.deepEqual(p.snapshot.contents().files, [{ path: 'a.ts', bytes, sha256: sha256(bytes) }]);
});

test('answers existence and listings, and never reads a missing file', (t) => {
  const p = project(t, { 'app/src/b.ts': '', 'app/src/a.ts': '' });
  assert.equal(p.fs.fileExists(p.at('app/src/a.ts')), true);
  assert.equal(p.fs.fileExists(p.at('app/src')), false);
  assert.equal(p.fs.directoryExists(p.at('app/src/')), true);
  assert.equal(p.fs.readFile(p.at('app/none.ts')), undefined);
  assert.equal(p.fs.readFile(p.at('app/src/a.ts')), '');
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('app/src')), { files: ['a.ts', 'b.ts'], directories: [], symlinks: [] });
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('app/none')), { files: [], directories: [], symlinks: [] });
  p.snapshot.check();
});

test('refuses invalid UTF-8 and UTF-16 files without replacing bytes', (t) => {
  for (const bytes of [Buffer.from([0x61, 0xff]), Buffer.from('\uFEFFa', 'utf16le'), Buffer.from('\uFEFFa', 'utf16le').swap16()]) {
    const p = project(t, { 'app/a.ts': bytes });
    assert.equal(p.fs.readFile(p.at('app/a.ts')), undefined);
    assert.throws(() => p.snapshot.check(), reason('INVALID_PROJECT'));
  }
});

test('reads the project, parent node_modules, parent package.json and the compiler library', (t) => {
  const p = project(t, {
    'package.json': '{"type":"module"}',
    'node_modules/dep/index.d.ts': 'export {};',
  });
  assert.equal(p.fs.fileExists(p.at('package.json')), true);
  assert.equal(p.fs.readFile(p.at('package.json')), '{"type":"module"}');
  assert.equal(p.fs.readFile(p.at('node_modules/dep/index.d.ts')), 'export {};');
  assert.equal(p.fs.fileExists(join(LIB, 'lib.es5.d.ts')), true);
  assert.match(p.fs.readFile(join(LIB, 'lib.es5.d.ts')), /interface Array/);
  // Parent folders exist for the compiler, but show only what it may read.
  assert.equal(p.fs.directoryExists(p.dir), true);
  assert.deepEqual(p.fs.getAccessibleEntries(p.dir), { files: ['package.json'], directories: ['node_modules'], symlinks: [] });
  assert.deepEqual(p.snapshot.refusedPaths(), []);
  assert.deepEqual(p.snapshot.contents().files.map((f) => f.path), ['package.json', 'node_modules/dep/index.d.ts']);
});

test('reports every other path as not found and records it', (t) => {
  const p = project(t, { 'base.json': '{}', 'other/x.ts': '', 'node_modules/dep/index.d.ts': '' });
  assert.equal(p.fs.readFile(p.at('base.json')), undefined);
  assert.equal(p.fs.fileExists(p.at('other/x.ts')), false);
  assert.equal(p.fs.directoryExists(p.at('other')), false);
  assert.equal(p.fs.readFile(p.at('app/../other/x.ts')), undefined);
  assert.equal(p.fs.realpath(p.at('other/none')), p.at('other/none'));
  assert.deepEqual(p.snapshot.refusedPaths(), ['base.json', 'other', 'other/none', 'other/x.ts'].map(p.at));
  assert.deepEqual(p.snapshot.contents().files, []);
  p.snapshot.check();
});

test('refuses a link that leads outside, also from a folder listing', (t) => {
  const p = project(t, { 'secret/key.ts': 'secret', 'app/a.ts': '' });
  p.link('app/file.ts', '../secret/key.ts');
  p.link('app/folder', '../secret');
  p.link('app/node_modules/dep', '../../secret');
  assert.equal(p.fs.readFile(p.at('app/file.ts')), undefined);
  assert.equal(p.fs.readFile(p.at('app/folder/key.ts')), undefined);
  assert.equal(p.fs.directoryExists(p.at('app/node_modules/dep')), false);
  assert.equal(p.fs.realpath(p.at('app/file.ts')), p.at('app/file.ts'));
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('app')), { files: ['a.ts'], directories: ['node_modules'], symlinks: [] });
  assert.deepEqual(
    p.snapshot.refusedPaths(),
    ['app/file.ts', 'app/folder', 'app/folder/key.ts', 'app/node_modules/dep'].map(p.at),
  );
});

test('follows a link that stays inside and records the real path answer', (t) => {
  const p = project(t, { 'app/packages/dep/index.d.ts': 'export {};' });
  p.link('app/node_modules/dep', '../packages/dep');
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('app/node_modules')), { files: [], directories: ['dep'], symlinks: ['dep'] });
  assert.equal(p.fs.readFile(p.at('app/node_modules/dep/index.d.ts')), 'export {};');
  assert.equal(p.fs.realpath(p.at('app/node_modules/dep')), p.at('app/packages/dep'));
  assert.equal(p.fs.realpath(p.at('app/packages/dep')), p.at('app/packages/dep'));
  assert.equal(p.fs.realpath(p.at('app/none')), p.at('app/none'));
  assert.deepEqual(p.snapshot.contents().links, [{ path: 'node_modules/dep', target: 'packages/dep' }]);
});

test('paths are relative to the lowest folder that holds all files read', (t) => {
  const p = project(t, { 'app/a.ts': '', 'node_modules/.store/dep/index.d.ts': '' });
  p.link('node_modules/dep', '.store/dep');
  p.fs.readFile(p.at('app/a.ts'));
  assert.equal(p.snapshot.contents().projectPath, '.');
  p.fs.realpath(p.at('node_modules/dep/index.d.ts'));
  p.fs.readFile(p.at('node_modules/.store/dep/index.d.ts'));
  const { projectPath, files, links } = p.snapshot.contents();
  assert.equal(projectPath, 'app');
  assert.deepEqual(files.map((f) => f.path), ['app/a.ts', 'node_modules/.store/dep/index.d.ts']);
  assert.deepEqual(links, [{ path: 'node_modules/dep/index.d.ts', target: 'node_modules/.store/dep/index.d.ts' }]);
  const schema = JSON.parse(readFileSync(join(import.meta.dirname, '../../schemas/links.schema.json'), 'utf8'));
  const validate = new Ajv({ strict: true }).compile(schema);
  assert.equal(validate({ schemaVersion: 1, links }), true);
  assert.equal(validate({ schemaVersion: 1, links, extra: 1 }), false);
  assert.equal(validate({ schemaVersion: 1, links: [{ path: 'a' }] }), false);
});

test('allows 64 MiB of source files in total, counting each file once and no library file', (t) => {
  const p = project(t, { 'app/big.ts': '', 'app/one.ts': 'x' });
  truncateSync(p.at('app/big.ts'), 64 * 1024 * 1024);
  p.link('app/same.ts', 'big.ts');
  p.fs.readFile(join(LIB, 'lib.es5.d.ts'));
  assert.equal(p.fs.readFile(p.at('app/big.ts')).length, 64 * 1024 * 1024);
  assert.equal(p.fs.readFile(p.at('app/same.ts')).length, 64 * 1024 * 1024);
  p.snapshot.check();
  assert.equal(p.fs.readFile(p.at('app/one.ts')), undefined);
  assert.throws(() => p.snapshot.check(), reason('INPUT_TOO_LARGE'));
});

test('finds a file that changed, disappeared or was linked elsewhere during the run', (t) => {
  const changes: ((p: ReturnType<typeof project>) => void)[] = [
    (p) => p.write('app/a.ts', 'B'),
    (p) => rmSync(p.at('app/a.ts')),
    (p) => { rmSync(p.at('app/l.ts')); p.link('app/l.ts', 'b.ts'); },
    (p) => { rmSync(p.at('app/l.ts')); p.link('app/l.ts', '../outside.ts'); },
  ];
  for (const change of changes) {
    const p = project(t, { 'app/a.ts': 'A', 'app/b.ts': 'B', 'outside.ts': 'A' });
    p.link('app/l.ts', 'a.ts');
    p.fs.readFile(p.at('app/a.ts'));
    p.fs.readFile(p.at('app/l.ts'));
    p.snapshot.verifyUnchanged();
    change(p);
    assert.throws(() => p.snapshot.verifyUnchanged(), reason('SOURCE_CHANGED'));
  }
});

test('converts a TypeScript range to byte offsets that count the byte order mark', (t) => {
  const text = 'const a = "é😀";\nexport {};';
  const p = project(t, { 'app/src/bom.ts': '\uFEFF' + text, 'app/src/plain.ts': text });
  p.fs.readFile(p.at('app/src/bom.ts'));
  p.fs.readFile(p.at('app/src/plain.ts'));
  const start = text.indexOf('export');
  // "é" is 2 bytes for 1 UTF-16 unit, "😀" is 4 bytes for 2 units.
  assert.deepEqual(p.snapshot.position(p.at('app/src/plain.ts'), start, text.length), {
    file: 'src/plain.ts', startByte: start + 3, endByte: text.length + 3, startUtf16: start, endUtf16: text.length,
  });
  assert.deepEqual(p.snapshot.position(p.at('app/src/bom.ts'), start, text.length), {
    file: 'src/bom.ts', startByte: start + 6, endByte: text.length + 6, startUtf16: start, endUtf16: text.length,
  });
  assert.throws(() => p.snapshot.position(p.at('app/src/bom.ts'), 0, text.length + 1), RangeError);
  assert.throws(() => p.snapshot.position(p.at('app/src/none.ts'), 0, 0), RangeError);
});

async function open(t: TestContext, p: ReturnType<typeof project>) {
  const api = new API({ cwd: p.snapshot.root, runExternalCode: false, fs: p.snapshot.callbacks });
  t.after(() => api.close());
  const loaded = await api.createSnapshot({ openProjects: [p.at('app/tsconfig.json')] });
  return loaded.getProjects()[0]!.program;
}

const config = (extra: object) =>
  JSON.stringify({ compilerOptions: { strict: true, target: 'es2022', module: 'esnext' }, include: ['src'], ...extra });

test('the compiler opens a project through the callbacks', async (t) => {
  const main = '\uFEFFimport { two } from "dep";\r\nexport const é: bigint = two;\r\n';
  const p = project(t, {
    'package.json': '{"type":"module"}',
    'app/tsconfig.json': config({}),
    'app/src/main.ts': main,
    'app/packages/dep/package.json': '{"name":"dep","types":"index.d.ts"}',
    'app/packages/dep/index.d.ts': 'export declare const two: bigint;\n',
  });
  p.link('app/node_modules/dep', '../packages/dep');
  const program = await open(t, p);
  assert.deepEqual(await program.getConfigFileParsingDiagnostics(), []);
  assert.deepEqual(await program.getProgramDiagnostics(), []);
  assert.deepEqual(await program.getSemanticDiagnostics(), []);
  const file = (await program.getSourceFile(p.at('app/src/main.ts')))!;
  const second = file.statements[1]!;
  const position = p.snapshot.position(p.at('app/src/main.ts'), second.getStart(file), second.end);
  assert.equal(Buffer.from(main).subarray(position.startByte, position.endByte).toString(), 'export const é: bigint = two;');
  p.snapshot.verifyUnchanged();
  const { projectPath, files, links } = p.snapshot.contents();
  assert.equal(projectPath, 'app');
  const names = files.map((f) => f.path);
  for (const name of ['package.json', 'app/tsconfig.json', 'app/src/main.ts', 'app/packages/dep/index.d.ts']) {
    assert.ok(names.includes(name), name);
  }
  assert.ok(!names.some((name) => name.includes('lib.es')));
  assert.ok(links.some((l) => l.path.startsWith('app/node_modules/dep') && l.target.startsWith('app/packages/dep')));
});

test('the compiler finds no import and no base configuration outside the project', async (t) => {
  const p = project(t, {
    'base.json': '{"compilerOptions":{"strict":true}}',
    'outside.ts': 'export const x = 1n;',
    'app/package.json': '{"type":"module"}',
    'app/tsconfig.json': config({ extends: '../base.json' }),
    'app/src/main.ts': 'import { x } from "../../outside.ts";\nexport const y = x;\n',
  });
  const program = await open(t, p);
  assert.notDeepEqual(await program.getConfigFileParsingDiagnostics(), []);
  assert.notDeepEqual(await program.getSemanticDiagnostics(), []);
  const refused = p.snapshot.refusedPaths();
  assert.ok(refused.includes(p.at('base.json')) && refused.includes(p.at('outside.ts')), refused.join());
  assert.deepEqual(p.snapshot.contents().files.map((f) => f.path).sort(), ['package.json', 'src/main.ts', 'tsconfig.json']);
  p.snapshot.check();
});

test('a file or folder that cannot be read does not make a callback throw', (t) => {
  const p = project(t, { 'app/a.ts': 'A', 'app/b.ts': 'B', 'app/dir/c.ts': '' });
  p.fs.readFile(p.at('app/b.ts'));
  chmodSync(p.at('app/b.ts'), 0);
  assert.throws(() => p.snapshot.verifyUnchanged(), reason('SOURCE_CHANGED'));
  chmodSync(p.at('app/a.ts'), 0);
  chmodSync(p.at('app/dir'), 0);
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('app/dir')), { files: [], directories: [], symlinks: [] });
  assert.equal(p.fs.readFile(p.at('app/a.ts')), undefined);
  assert.throws(() => p.snapshot.check(), reason('INVALID_PROJECT'));
  chmodSync(p.at('app/dir'), 0o755);
});
