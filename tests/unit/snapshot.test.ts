import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import { createServer } from 'node:net';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Ajv } from 'ajv';
import { API } from 'typescript/async';
import { serverFS, type FileSystemCallbacks } from 'typescript/fs';
import { sha256 } from '../../src/hash.ts';
import { readChecked, SnapshotError, SourceSnapshot, unsaveablePath } from '../../src/frontend/snapshot.ts';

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

// Replaces a node:fs function, also for modules that imported it by name.
function patch(t: TestContext, name: 'statSync' | 'lstatSync' | 'readSync' | 'fstatSync', replacement: (path: string) => unknown) {
  const mocked = t.mock.method(fs, name, replacement);
  syncBuiltinESMExports();
  t.after(() => { mocked.mock.restore(); syncBuiltinESMExports(); });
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
  // A listing that hides names counts as refused: a pattern could have matched one of them.
  assert.deepEqual(p.snapshot.refusedPaths(), [p.dir]);
  assert.deepEqual(p.snapshot.contents().files.map((f) => f.path), ['node_modules/dep/index.d.ts', 'package.json']);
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

test('lists an approved root that holds the project, also with a root inside it approved', (t) => {
  const p = project(t, { 'app/a.ts': '', 'deps/x.d.ts': '', 'deps/inner/y.d.ts': '' });
  // The roots of each case, and the folder that is listed.
  const cases: [string[], string, string[]][] = [
    [[p.dir], p.dir, ['app', 'deps']],
    [[p.at('deps'), p.at('deps/inner')], p.at('deps'), ['inner']],
    [[p.at('deps/inner'), p.at('deps')], p.at('deps'), ['inner']],
  ];
  for (const [roots, listed, folders] of cases) {
    const snapshot = new SourceSnapshot(p.at('app'), LIB, undefined, roots);
    const list = snapshot.callbacks.getAccessibleEntries as unknown as (path: string) => { directories: string[] };
    assert.deepEqual(list(listed).directories, folders, roots.join());
    assert.deepEqual(snapshot.refusedPaths(), [], roots.join());
    assert.ok(snapshot.externalRoots().includes(relative(p.at('app'), listed)), roots.join());
  }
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
  const valid = { schemaVersion: 1, links, unreadFiles: [], unreadFolders: ['a'] };
  assert.equal(validate(valid), true);
  assert.equal(validate({ ...valid, extra: 1 }), false);
  assert.equal(validate({ ...valid, links: [{ path: 'a' }] }), false);
  assert.equal(validate({ ...valid, unreadFiles: [''] }), false);
  assert.equal(validate({ schemaVersion: 1, links, unreadFolders: [] }), false);
  assert.equal(validate({ schemaVersion: 1, links, unreadFiles: [] }), false);
});

test('allows 64 MiB of saved files in total, counting every path and no library file', (t) => {
  const p = project(t, { 'app/big.ts': '', 'app/one.ts': 'x' });
  truncateSync(p.at('app/big.ts'), 32 * 1024 * 1024);
  p.link('app/same.ts', 'big.ts');
  p.fs.readFile(join(LIB, 'lib.es5.d.ts'));
  assert.equal(p.fs.readFile(p.at('app/big.ts')).length, 32 * 1024 * 1024);
  assert.equal(p.fs.readFile(p.at('app/same.ts')).length, 32 * 1024 * 1024);
  p.fs.readFile(p.at('app/same.ts'));
  p.snapshot.check();
  assert.equal(p.fs.readFile(p.at('app/one.ts')), undefined);
  assert.throws(() => p.snapshot.check(), reason('INPUT_TOO_LARGE'));
});

test('does not read on in a file that grew after its size was taken, however large it is', (t) => {
  const p = project(t, { 'app/big.ts': '' });
  truncateSync(p.at('app/big.ts'), 64 * 1024 * 1024 + 1);
  const stat = fs.statSync;
  patch(t, 'statSync', (path: string) => Object.assign(stat(path), { size: 0 }));
  const fstat = fs.fstatSync;
  patch(t, 'fstatSync', (fd: any) => Object.assign(fstat(fd), { size: 0 }));
  assert.equal(p.fs.readFile(p.at('app/big.ts')), undefined);
  assert.throws(() => p.snapshot.check(), reason('SOURCE_CHANGED'));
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
  p.snapshot.check();
  assert.equal(p.fs.readFile(p.at('app/a.ts')), undefined);
  assert.throws(() => p.snapshot.check(), reason('INVALID_PROJECT'));
  chmodSync(p.at('app/dir'), 0o755);
});

test('returns the paths it said exist but no saved file shows, and never their contents', (t) => {
  const p = project(t, {
    'app/a.ts': '', 'app/unread.js': 'secret', 'app/listed/x.css': '', 'app/empty/y': '', 'app/seen/b.ts': '',
    'node_modules/dep/index.js': '',
  });
  p.fs.readFile(p.at('app/a.ts'));
  p.fs.readFile(p.at('app/seen/b.ts'));
  assert.equal(p.fs.fileExists(p.at('app/unread.js')), true);
  assert.equal(p.fs.fileExists(p.at('app/a.ts')), true);
  assert.equal(p.fs.fileExists(p.at('app/none.js')), false);
  assert.equal(p.fs.directoryExists(p.at('app/seen')), true);
  assert.equal(p.fs.directoryExists(p.at('app/empty')), true);
  assert.equal(p.fs.directoryExists(p.dir), true);
  p.fs.getAccessibleEntries(p.at('app/listed'));
  assert.equal(p.snapshot.contents().projectPath, '.');
  assert.deepEqual(p.snapshot.contents().unreadFiles, ['listed/x.css', 'unread.js']);
  assert.deepEqual(p.snapshot.contents().unreadFolders, ['empty', 'listed']);
  // A path outside the folder of the saved files moves the base folder.
  p.fs.fileExists(p.at('node_modules/dep/index.js'));
  p.fs.directoryExists(p.at('node_modules/dep'));
  const { projectPath, unreadFiles, unreadFolders } = p.snapshot.contents();
  assert.equal(projectPath, 'app');
  assert.deepEqual(unreadFiles, ['app/listed/x.css', 'app/unread.js', 'node_modules/dep/index.js']);
  assert.deepEqual(unreadFolders, ['app/empty', 'app/listed', 'node_modules/dep']);
});

test('finds a link that changed and an unread path that disappeared', (t) => {
  const changes: ((p: ReturnType<typeof project>) => void)[] = [
    (p) => { rmSync(p.at('app/node_modules/dep')); p.link('app/node_modules/dep', '../B'); },
    (p) => rmSync(p.at('app/node_modules/dep')),
    (p) => rmSync(p.at('app/unread.js')),
    (p) => { rmSync(p.at('app/unread.js')); mkdirSync(p.at('app/unread.js')); },
    (p) => rmSync(p.at('app/folder'), { recursive: true }),
    (p) => rmSync(p.at('app/listed/x.css')),
  ];
  for (const change of changes) {
    const p = project(t, { 'app/A/i.d.ts': '', 'app/B/i.d.ts': '', 'app/unread.js': '', 'app/folder/f': '', 'app/listed/x.css': '' });
    p.link('app/node_modules/dep', '../A');
    p.fs.realpath(p.at('app/node_modules/dep'));
    p.fs.readFile(p.at('app/A/i.d.ts'));
    p.fs.fileExists(p.at('app/unread.js'));
    p.fs.directoryExists(p.at('app/folder'));
    p.fs.getAccessibleEntries(p.at('app/listed'));
    p.snapshot.verifyUnchanged();
    change(p);
    assert.throws(() => p.snapshot.verifyUnchanged(), reason('SOURCE_CHANGED'));
  }
});

test('reports an earlier failure when it verifies', (t) => {
  const p = project(t, { 'app/a.ts': Buffer.from([0xff]) });
  p.fs.readFile(p.at('app/a.ts'));
  assert.throws(() => p.snapshot.verifyUnchanged(), reason('INVALID_PROJECT'));
});

test('refuses a sibling folder whose name starts like the project folder', (t) => {
  const p = project(t, { 'app2/x.ts': '' });
  assert.equal(p.fs.fileExists(p.at('app2/x.ts')), false);
  assert.equal(p.fs.readFile(p.at('app2/x.ts')), undefined);
  assert.deepEqual(p.snapshot.refusedPaths(), [p.at('app2/x.ts')]);
});

test('counts a named pipe as missing, so no read can block', (t) => {
  const p = project(t, {});
  execFileSync('/usr/bin/mkfifo', [p.at('app/pipe.ts')]);
  // These come first: reading a pipe would hang the test instead of failing it.
  assert.equal(p.fs.fileExists(p.at('app/pipe.ts')), false);
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('app')), { files: [], directories: [], symlinks: [] });
  assert.equal(p.fs.readFile(p.at('app/pipe.ts')), undefined);
});

test('the base folder holds the target of a recorded link', (t) => {
  const p = project(t, { 'app/a.ts': '', 'node_modules/.store/dep/index.d.ts': '' });
  p.link('app/node_modules/dep', '../../node_modules/.store/dep');
  p.fs.readFile(p.at('app/a.ts'));
  p.fs.realpath(p.at('app/node_modules/dep'));
  const { projectPath, links } = p.snapshot.contents();
  assert.equal(projectPath, 'app');
  assert.deepEqual(links, [{ path: 'app/node_modules/dep', target: 'node_modules/.store/dep' }]);
});

test('records no link that starts or ends in the compiler library', (t) => {
  const p = project(t, { 'app/a.ts': '', 'lib/lib.d.ts': '' });
  p.link('lib/out.d.ts', '../app/a.ts');
  p.link('app/in.d.ts', '../lib/lib.d.ts');
  const snapshot = new SourceSnapshot(p.at('app'), p.at('lib'));
  const fs = snapshot.callbacks as typeof p.fs;
  fs.readFile(p.at('app/a.ts'));
  assert.equal(fs.realpath(p.at('lib/out.d.ts')), p.at('app/a.ts'));
  assert.equal(fs.realpath(p.at('app/in.d.ts')), p.at('lib/lib.d.ts'));
  assert.deepEqual(snapshot.contents().links, []);
  assert.equal(snapshot.contents().projectPath, '.');
});

test('a file that disappears while it is looked up does not make a callback throw', (t) => {
  const p = project(t, { 'app/a.ts': '', 'app/lib/b.ts': '' });
  const gone = () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); };
  patch(t, 'lstatSync', gone);
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('app')), { files: ['a.ts'], directories: ['lib'], symlinks: [] });
  patch(t, 'statSync', gone);
  assert.equal(p.fs.fileExists(p.at('app/lib/b.ts')), false);
  assert.equal(p.fs.readFile(p.at('app/lib/b.ts')), undefined);
  p.snapshot.check();
});

// Callbacks that know only what contents() returns, as "reproduce" will.
function replay(base: string, saved: ReturnType<SourceSnapshot['contents']>) {
  const at = (path: string) => join(base, path);
  const files = new Map(saved.files.map((file) => [at(file.path), file.bytes]));
  const links = new Map(saved.links.map((link) => [at(link.path), at(link.target)]));
  const present = new Set([...files.keys(), ...saved.unreadFiles.map(at)]);
  const folders = new Set(saved.unreadFolders.map(at));
  for (const path of [...present, ...folders, ...links.keys(), ...links.values()]) {
    for (let folder = dirname(path); !folders.has(folder) && folder !== dirname(folder); folder = dirname(folder)) folders.add(folder);
  }
  const lib = (path: string) => path === LIB || path.startsWith(LIB + '/');
  const unread = new Set(saved.unreadFiles.map(at));
  const unreadReads: string[] = [];
  const callbacks = {
    readFile: (path: string) => {
      if (unread.has(path)) unreadReads.push(path);
      return lib(path) ? readFileSync(path, 'utf8') : files.get(path)?.toString().replace(/^\uFEFF/, '');
    },
    fileExists: (path: string) => (lib(path) ? fs.existsSync(path) : present.has(path)),
    directoryExists: (path: string) => folders.has(path) || path === LIB,
    getAccessibleEntries: (path: string) => {
      const names = (paths: Set<string>) => [...paths].filter((p) => p !== path && dirname(p) === path).map((p) => basename(p)).sort();
      const entries = { files: names(present), directories: names(folders) };
      return { ...entries, symlinks: [...entries.files, ...entries.directories].filter((name) => links.has(join(path, name))) };
    },
    realpath: (path: string) => links.get(path) ?? path,
    stat: serverFS.fakeStat,
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };
  return { callbacks: callbacks as FileSystemCallbacks, unreadReads };
}

test('the saved paths give the compiler the same result again', async (t) => {
  const p = project(t, {
    'app/package.json': '{"type":"module"}',
    'app/tsconfig.json': config({}),
    'app/src/main.ts': 'import "./setup.js";\nimport raw from "raw";\nimport { two } from "dep";\nexport const x = [raw, two];\n',
    'app/src/setup.js': 'globalThis.ready = true;\n',
    'app/node_modules/raw/package.json': '{"name":"raw","type":"module","main":"index.js"}',
    'app/node_modules/raw/index.js': 'export default 1n;\n',
    'app/packages/dep/package.json': '{"name":"dep","types":"index.d.ts"}',
    'app/packages/dep/index.d.ts': 'export declare const two: bigint;\n',
    'app/src/z/x.ts': 'export const z = 1n;\n',
  });
  p.link('app/node_modules/dep', '../packages/dep');
  p.link('app/src/b', 'z');
  const diagnostics = async (fileSystem: FileSystemCallbacks) => {
    const api = new API({ cwd: p.at('app'), runExternalCode: false, fs: fileSystem });
    try {
      const program = (await api.createSnapshot({ openProjects: [p.at('app/tsconfig.json')] })).getProjects()[0]!.program;
      const all = [...(await program.getProgramDiagnostics()), ...(await program.getSemanticDiagnostics())];
      return all.map((d) => [d.code, d.fileName, d.pos, d.text]);
    } finally {
      await api.close();
    }
  };
  const first = await diagnostics(p.snapshot.callbacks);
  assert.deepEqual(first.map((d) => d[0]), [7016]);
  const saved = p.snapshot.contents();
  // The base folder can lie above the temporary folder, for example when ~/node_modules exists.
  const base = resolve(p.at('app'), ...saved.projectPath.split('/').map((part) => (part === '.' ? '.' : '..')));
  rmSync(p.at('app'), { recursive: true });
  const again = replay(base, saved);
  assert.deepEqual(await diagnostics(again.callbacks), first);
  assert.deepEqual(again.unreadReads, []);
});

test('refuses a line feed in any path it would record', (t) => {
  const uses: [string, (p: ReturnType<typeof project>) => void][] = [
    ['saved file', (p) => p.fs.readFile(p.at('app/a\nb.ts'))],
    ['unread file', (p) => p.fs.fileExists(p.at('app/a\nb.ts'))],
    ['unread folder', (p) => p.fs.directoryExists(p.at('app/a\nb'))],
    ['listed name', (p) => p.fs.getAccessibleEntries(p.at('app'))],
    ['link', (p) => p.fs.realpath(p.at('app/l\nk'))],
    ['link target', (p) => p.fs.realpath(p.at('app/clean'))],
  ];
  for (const [name, use] of uses) {
    const p = project(t, { 'app/a\nb.ts': '', 'app/a\nb/c': '', 'app/t.ts': '' });
    p.link('app/l\nk', 't.ts');
    p.link('app/clean', 'a\nb.ts');
    p.snapshot.check();
    use(p);
    assert.throws(() => p.snapshot.check(), reason('INVALID_PROJECT'), name);
    assert.throws(() => p.snapshot.verifyUnchanged(), reason('INVALID_PROJECT'), name);
  }
});

test('refuses a line feed in the project path only when the path is recorded', (t) => {
  const p = project(t, { 'package.json': '{}', 'x\ny/a.ts': '' });
  const snapshot = new SourceSnapshot(p.at('x\ny'), LIB);
  const fs = snapshot.callbacks as typeof p.fs;
  fs.readFile(p.at('x\ny/a.ts'));
  // The base folder is the project folder, so its own name is in no recorded path.
  snapshot.check();
  fs.readFile(p.at('package.json'));
  assert.throws(() => snapshot.check(), reason('INVALID_PROJECT'));
});

test('a link to a parent folder shows no more than the parent folder itself does', (t) => {
  const p = project(t, { 'package.json': '{}', 'node_modules/n/index.js': '', 'private-client-name/x': '', 'passwords.txt': '', 'app/a.ts': '' });
  p.link('app/up', '../..');
  p.link('app/direct', '..');
  p.link('app/node_modules/out', '../..');
  const allowed = { files: ['package.json'], directories: ['node_modules'], symlinks: [] };
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('app/direct')), allowed);
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('app/node_modules/out')), allowed);
  // Two levels up is the parent of this project's temporary folder.
  const above = p.fs.getAccessibleEntries(p.at('app/up'));
  assert.ok([...above.files, ...above.directories].every((name) => name === 'package.json' || name === 'node_modules'));
  assert.deepEqual(p.snapshot.refusedPaths(), ['app/direct', 'app/node_modules/out', 'app/up'].map(p.at));
  const { files, links, unreadFiles, unreadFolders } = p.snapshot.contents();
  const recorded = [...files.map((f) => f.path), ...links.flatMap((l) => [l.path, l.target]), ...unreadFiles, ...unreadFolders];
  assert.deepEqual(recorded.filter((path) => /private-client-name|passwords/.test(path)), []);
});

test('keeps the first real path answer and reports a later different one', (t) => {
  const p = project(t, { 'app/A/i': '', 'app/B/i': '' });
  p.link('app/l', 'A');
  const relink = (target: string) => { rmSync(p.at('app/l')); p.link('app/l', target); };
  assert.equal(p.fs.realpath(p.at('app/l')), p.at('app/A'));
  assert.equal(p.fs.realpath(p.at('app/l')), p.at('app/A'));
  p.snapshot.check();
  relink('B');
  assert.equal(p.fs.realpath(p.at('app/l')), p.at('app/A'));
  relink('A');
  assert.deepEqual(p.snapshot.contents().links, [{ path: 'l', target: 'A' }]);
  assert.throws(() => p.snapshot.verifyUnchanged(), reason('SOURCE_CHANGED'));
});

test('reports a path that was its own real path and became a link', (t) => {
  const p = project(t, { 'app/a': '', 'app/b': '' });
  assert.equal(p.fs.realpath(p.at('app/a')), p.at('app/a'));
  rmSync(p.at('app/a'));
  p.link('app/a', 'b');
  assert.throws(() => p.snapshot.verifyUnchanged(), reason('SOURCE_CHANGED'));
});

test('keeps the first existence answer and reports a later different one', (t) => {
  const asks: ((p: ReturnType<typeof project>) => void)[] = [
    (p) => assert.equal(p.fs.directoryExists(p.at('app/x')), false),
    (p) => assert.equal(p.fs.fileExists(p.at('app/x')), true),
    (p) => p.fs.getAccessibleEntries(p.at('app')),
  ];
  for (const ask of asks) {
    const p = project(t, { 'app/x': '' });
    assert.equal(p.fs.fileExists(p.at('app/x')), true);
    // Asking for the other kind is not a different answer.
    assert.equal(p.fs.directoryExists(p.at('app/x')), false);
    p.snapshot.check();
    rmSync(p.at('app/x'));
    mkdirSync(p.at('app/x'));
    ask(p);
    rmSync(p.at('app/x'), { recursive: true });
    p.write('app/x', '');
    assert.deepEqual(p.snapshot.contents().unreadFiles, ['x']);
    assert.throws(() => p.snapshot.verifyUnchanged(), reason('SOURCE_CHANGED'));
  }
});

test('does not load a file that is over the limit', (t) => {
  const p = project(t, { 'app/big.ts': '' });
  truncateSync(p.at('app/big.ts'), 64 * 1024 * 1024 + 1);
  let reads = 0;
  patch(t, 'readSync', () => { reads += 1; return 0; });
  assert.equal(p.fs.readFile(p.at('app/big.ts')), undefined);
  assert.throws(() => p.snapshot.check(), reason('INPUT_TOO_LARGE'));
  assert.equal(reads, 0);
});

test('opens a project given through a link', (t) => {
  const p = project(t, { 'app/a.ts': 'A' });
  p.link('alias', 'app');
  const snapshot = new SourceSnapshot(p.at('alias'), LIB);
  assert.equal(snapshot.root, p.at('app'));
  assert.equal((snapshot.callbacks as typeof p.fs).readFile(p.at('app/a.ts')), 'A');
});

test('reading a folder gives nothing and is no failure', (t) => {
  const p = project(t, { 'app/dir/a.ts': '' });
  assert.equal(p.fs.readFile(p.at('app/dir')), undefined);
  p.snapshot.check();
});

test('records no existing path of the compiler library', (t) => {
  const p = project(t, {});
  assert.equal(p.fs.directoryExists(LIB), true);
  assert.equal(p.fs.fileExists(join(LIB, 'lib.es5.d.ts')), true);
  const { projectPath, unreadFiles, unreadFolders } = p.snapshot.contents();
  assert.deepEqual([projectPath, unreadFiles, unreadFolders], ['.', [], []]);
});

test('reads a library folder that is given through a link, under both paths', (t) => {
  const p = project(t, { 'lib/lib.d.ts': 'L' });
  p.link('linked-lib', 'lib');
  const snapshot = new SourceSnapshot(p.at('app'), p.at('linked-lib'));
  const fs = snapshot.callbacks as typeof p.fs;
  assert.equal(fs.readFile(p.at('linked-lib/lib.d.ts')), 'L');
  assert.equal(fs.readFile(p.at('lib/lib.d.ts')), 'L');
  assert.deepEqual(snapshot.contents().files, []);
});

test('reports an answer that contradicts an earlier one, also when the path is back afterwards', (t) => {
  type Project = ReturnType<typeof project>;
  const cases: [string, (p: Project) => void, (p: Project) => void][] = [
    ['file, then no text', (p) => p.fs.fileExists(p.at('app/d/x.ts')), (p) => p.fs.readFile(p.at('app/d/x.ts'))],
    ['folder, then not listed', (p) => p.fs.directoryExists(p.at('app/d')), (p) => p.fs.getAccessibleEntries(p.at('app/d'))],
    ['file, then no real path', (p) => p.fs.fileExists(p.at('app/d/x.ts')), (p) => p.fs.realpath(p.at('app/d/x.ts'))],
    ['text, then no file', (p) => p.fs.readFile(p.at('app/d/x.ts')), (p) => p.fs.fileExists(p.at('app/d/x.ts'))],
    ['real path, then no file', (p) => p.fs.realpath(p.at('app/d/x.ts')), (p) => p.fs.fileExists(p.at('app/d/x.ts'))],
    ['listed, then listed without it', (p) => p.fs.getAccessibleEntries(p.at('app/d')), (p) => p.fs.getAccessibleEntries(p.at('app/d'))],
  ];
  for (const [name, first, later] of cases) {
    const p = project(t, { 'app/d/x.ts': '' });
    first(p);
    p.snapshot.check();
    rmSync(p.at(name.startsWith('folder') ? 'app/d' : 'app/d/x.ts'), { recursive: true });
    later(p);
    p.write('app/d/x.ts', '');
    assert.throws(() => p.snapshot.verifyUnchanged(), reason('SOURCE_CHANGED'), name);
  }
});

test('compares the listed folder itself with the earlier answer about it', (t) => {
  const p = project(t, { 'app/x': '' });
  p.fs.fileExists(p.at('app/x'));
  rmSync(p.at('app/x'));
  mkdirSync(p.at('app/x'));
  p.fs.getAccessibleEntries(p.at('app/x'));
  assert.throws(() => p.snapshot.check(), reason('SOURCE_CHANGED'));
});

test('shows no name inside a parent folder called package.json', (t) => {
  const p = project(t, { 'package.json/secret.ts': '' });
  p.link('app/up', '..');
  const empty = { files: [], directories: [], symlinks: [] };
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('package.json')), empty);
  assert.deepEqual(p.fs.getAccessibleEntries(p.at('app/up/package.json')), empty);
  // A listing that drops names is refused: the folder only, never a name in it.
  assert.deepEqual(p.snapshot.refusedPaths(), [p.at('app/up/package.json'), p.at('package.json')]);
});

const SECRET = 'API_TOKEN=hunter2-secret';

// Everything that leaves the snapshot or the compiler, as one text.
function shown(p: ReturnType<typeof project>, extra: unknown = []) {
  const { files, ...rest } = p.snapshot.contents();
  return JSON.stringify([files.map((f) => [f.path, f.bytes.toString()]), rest, p.snapshot.refusedPaths(), extra]);
}

test('gives contents only of a file whose real name has the extension asked for', (t) => {
  const p = project(t, {
    'app/.env': SECRET, 'app/.git/config': SECRET, 'app/data.json': SECRET, 'app/real.ts': 'export {};',
    'app/store/pkg/index.d.ts': 'D', 'app/store/file.d.ts': 'F', 'app/notes.txt': SECRET, 'app/x.env': SECRET,
  });
  p.link('app/src/env.ts', '../.env');
  p.link('app/src/git.ts', '../.git/config');
  p.link('app/src/json.ts', '../data.json');
  p.link('app/src/text.json', '../notes.txt');
  p.link('app/src/ok.ts', '../real.ts');
  p.link('app/node_modules/pkg', '../store/pkg');
  p.link('app/node_modules/f/index.d.ts', '../../store/file.d.ts');
  const refused = ['app/src/env.ts', 'app/src/git.ts', 'app/src/json.ts', 'app/src/text.json', 'app/.env', 'app/.git/config', 'app/notes.txt', 'app/x.env'];
  for (const path of refused) assert.equal(p.fs.readFile(p.at(path)), undefined, path);
  assert.equal(p.fs.readFile(p.at('app/src/ok.ts')), 'export {};');
  assert.equal(p.fs.readFile(p.at('app/node_modules/pkg/index.d.ts')), 'D');
  assert.equal(p.fs.readFile(p.at('app/node_modules/f/index.d.ts')), 'F');
  assert.deepEqual(p.snapshot.refusedPaths(), refused.map(p.at).sort());
  assert.ok(!shown(p).includes('hunter2'));
  p.snapshot.check();
  assert.throws(() => p.snapshot.verifyUnchanged(), reason('INVALID_PROJECT'));
});

test('reads every extension that the compiler reads as source or configuration', (t) => {
  const names = ['a.ts', 'a.tsx', 'a.mts', 'a.cts', 'a.js', 'a.jsx', 'a.mjs', 'a.cjs', 'a.json', 'a.d.ts'];
  const p = project(t, Object.fromEntries(names.map((name) => [`app/${name}`, name])));
  for (const name of names) assert.equal(p.fs.readFile(p.at(`app/${name}`)), name);
});

async function allDiagnostics(t: TestContext, p: ReturnType<typeof project>) {
  const program = await open(t, p);
  const found = [
    ...(await program.getConfigFileParsingDiagnostics()), ...(await program.getProgramDiagnostics()),
    ...(await program.getSyntacticDiagnostics()), ...(await program.getBindDiagnostics()),
    ...(await program.getSemanticDiagnostics()), ...(await program.getGlobalDiagnostics()),
  ];
  return found.map((d) => [d.code, d.fileName, d.text]);
}

test('the compiler gets no secret through a link, an extends or an import', async (t) => {
  const projects: [string, object, Record<string, string>][] = [
    ['.env', {}, { 'src/x.ts': '../.env' }],
    ['.git/config', {}, { 'src/x.ts': '../.git/config' }],
    ['.json', {}, { 'src/x.ts': '../data.json' }],
    ['extends', { extends: './.env' }, {}],
    ['extends a link', { extends: './base.json' }, { 'base.json': '.env' }],
  ];
  for (const [name, extra, links] of projects) {
    const p = project(t, {
      'app/package.json': '{"type":"module"}', 'app/tsconfig.json': config(extra),
      'app/src/main.ts': Object.keys(links).includes('src/x.ts') ? 'import { x } from "./x.js";\nexport const y = x;\n' : 'export {};',
      'app/.env': SECRET, 'app/.git/config': SECRET, 'app/data.json': `{"${SECRET}": 1}`,
    });
    for (const [path, target] of Object.entries(links)) p.link(`app/${path}`, target);
    const diagnostics = await allDiagnostics(t, p);
    assert.ok(diagnostics.length > 0, name);
    assert.ok(!shown(p, diagnostics).includes('hunter2'), `${name}: ${shown(p, diagnostics)}`);
    assert.notDeepEqual(p.snapshot.refusedPaths(), [], name);
  }
});

for (const option of ['incremental', 'composite']) {
  test(`a project with ${option} and build information from an earlier build still opens`, async (t) => {
    const p = project(t, {
      'app/package.json': '{"type":"module"}',
      'app/tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, target: 'es2022', module: 'esnext', [option]: true, outDir: 'out', rootDir: 'src' }, include: ['src'] }),
      'app/src/main.ts': 'export const x = 1n;\n',
    });
    execFileSync(join(LIB, 'tsc'), ['-p', p.at('app/tsconfig.json')]);
    assert.ok(fs.existsSync(p.at('app/out/tsconfig.tsbuildinfo')) || fs.existsSync(p.at('app/tsconfig.tsbuildinfo')));
    // The compiler never asks for the build information, so no rule for its extension is needed.
    const asked: string[] = [];
    const readFile = p.fs.readFile;
    p.fs.readFile = (path: string) => { asked.push(path); return readFile(path); };
    const program = await open(t, p);
    assert.deepEqual([...(await program.getProgramDiagnostics()), ...(await program.getSemanticDiagnostics())], []);
    await program.getJavaScriptEmit([p.at('app/src/main.ts')]);
    assert.ok(asked.includes(p.at('app/src/main.ts')));
    assert.deepEqual(asked.filter((path) => path.endsWith('.tsbuildinfo')), []);
    assert.deepEqual(p.snapshot.refusedPaths(), []);
    assert.ok(!p.snapshot.contents().files.some((f) => f.path.endsWith('.tsbuildinfo')));
    p.snapshot.check();
    p.snapshot.verifyUnchanged();
  });
}

test('the compiler reads a package store that uses linked folders and linked files', async (t) => {
  const p = project(t, {
    'app/package.json': '{"type":"module"}',
    'app/tsconfig.json': config({}),
    'app/src/main.ts': 'import { a } from "folder";\nimport { b } from "file";\nexport const x: bigint = a + b;\n',
    'app/node_modules/.store/folder@1/node_modules/folder/package.json': '{"name":"folder","types":"index.d.ts"}',
    'app/node_modules/.store/folder@1/node_modules/folder/index.d.ts': 'export declare const a: bigint;\n',
    'app/node_modules/.store/file@1/package.json': '{"name":"file","types":"index.d.ts"}',
    'app/node_modules/.store/file@1/index.d.ts': 'export declare const b: bigint;\n',
  });
  p.link('app/node_modules/folder', '.store/folder@1/node_modules/folder');
  p.link('app/node_modules/file/package.json', '../.store/file@1/package.json');
  p.link('app/node_modules/file/index.d.ts', '../.store/file@1/index.d.ts');
  assert.deepEqual(await allDiagnostics(t, p), []);
  assert.deepEqual(p.snapshot.refusedPaths(), []);
});

type Callbacks = ReturnType<typeof project>['fs'];
const QUESTIONS = ['readFile', 'fileExists', 'directoryExists', 'getAccessibleEntries', 'realpath'] as const;

// Callbacks that also write down every question with its answer.
function recording(callbacks: Callbacks) {
  const asked: [(typeof QUESTIONS)[number], string, unknown][] = [];
  const wrapped = { ...callbacks };
  for (const name of QUESTIONS) {
    wrapped[name] = (path: string) => {
      const answer = callbacks[name](path);
      asked.push([name, path, answer]);
      return answer;
    };
  }
  return { wrapped, asked };
}

async function compile(t: TestContext, root: string, callbacks: Callbacks) {
  const api = new API({ cwd: root, runExternalCode: false, fs: callbacks });
  t.after(() => api.close());
  const program = (await api.createSnapshot({ openProjects: [join(root, 'tsconfig.json')] })).getProjects()[0]!.program;
  const found = [...(await program.getProgramDiagnostics()), ...(await program.getSemanticDiagnostics())];
  const { outputFiles } = await program.getJavaScriptEmit([join(root, 'src/main.ts')]);
  return { diagnostics: found.map((d) => [d.code, d.fileName, d.pos, d.text]), javascript: [...outputFiles].map(([, file]) => file.text) };
}

test('a saved bundle answers every question as the disk did, with the project deleted', async (t) => {
  const p = project(t, {
    'package.json': '{"type":"module"}',
    'node_modules/up/package.json': '{"name":"up","types":"index.d.ts"}',
    'node_modules/up/index.d.ts': '\uFEFFexport declare const three: bigint;\n',
    'app/package.json': '{"type":"module"}',
    'app/base.json': '{"compilerOptions":{"strict":true,"target":"es2022","module":"esnext"}}',
    'app/tsconfig.json': '{"extends":"./base.json","include":["src"]}',
    'app/src/main.ts': 'import "./setup.js";\nimport raw from "raw";\nimport { two } from "dep";\nimport { one } from "file";\nimport { three } from "up";\nimport { z } from "./b/x.js";\nexport const x = [raw, one, two, three, z];\n',
    'app/src/setup.js': 'globalThis.ready = true;\n',
    'app/src/notes.txt': 'not read',
    'app/src/empty/y.css': '',
    'app/src/z/x.ts': 'export const z = 1n;\n',
    'app/node_modules/raw/package.json': '{"name":"raw","type":"module","main":"index.js"}',
    'app/node_modules/raw/index.js': 'export default 1n;\n',
    'app/node_modules/file/package.json': '{"name":"file","types":"index.d.ts"}',
    'app/store/one.d.ts': 'export declare const one: bigint;\n',
    'app/packages/dep/package.json': '{"name":"dep","types":"index.d.ts"}',
    'app/packages/dep/index.d.ts': 'export declare const two: bigint;\n',
  });
  p.link('app/node_modules/dep', '../packages/dep');
  p.link('app/node_modules/file/index.d.ts', '../../store/one.d.ts');
  p.link('app/src/b', 'z');
  const first = recording(p.fs);
  const result = await compile(t, p.at('app'), first.wrapped);
  p.snapshot.check();
  const saved = p.snapshot.contents();
  assert.ok(first.asked.length > 50 && saved.links.length > 0 && saved.unreadFiles.length > 0);
  // The base folder of the bundle can be anywhere, and nothing needs to exist there.
  const base = join(p.dir, 'elsewhere', 'source');
  const root = join(base, saved.projectPath);
  const original = resolve(p.at('app'), ...saved.projectPath.split('/').filter((part) => part !== '.').map(() => '..'));
  // The library stays where it is, also when the base folder lies above it.
  const moved = (value: unknown): unknown => JSON.parse(JSON.stringify(value ?? null), (_, text) => {
    if (typeof text !== 'string' || text.startsWith(LIB)) return text;
    return text === original ? base : text.replaceAll(original + '/', base + '/');
  });
  rmSync(p.at('app'), { recursive: true });
  rmSync(p.at('node_modules'), { recursive: true });
  rmSync(p.at('package.json'));

  const asked = new SourceSnapshot(root, LIB, saved);
  const fsAgain = asked.callbacks as Callbacks;
  for (const [name, path, answer] of first.asked) {
    const there = moved(path) as string;
    assert.deepEqual(fsAgain[name](there) ?? null, moved(answer), `${name} ${path}`);
  }
  assert.deepEqual(asked.missingReads(), []);
  asked.verifyUnchanged();
  // It names the folder that stands for source/ here.
  assert.deepEqual(asked.contents(), { ...saved, absoluteBase: base });

  // And the compiler itself, on a fresh snapshot of the same bundle.
  const fresh = new SourceSnapshot(root, LIB, saved);
  const again = await compile(t, root, fresh.callbacks as Callbacks);
  assert.deepEqual(again, moved(result));
  assert.deepEqual(fresh.missingReads(), []);
  // The compiler reads files side by side, in an order that differs from run to run.
  assert.deepEqual(fresh.contents(), { ...saved, absoluteBase: base });
});

test('shows every read of contents that the bundle does not have', (t) => {
  const p = project(t, { 'app/on-disk.ts': 'must not be read' });
  const root = p.at('nowhere/app');
  const snapshot = new SourceSnapshot(root, LIB, {
    projectPath: 'app',
    files: [{ path: 'app/a.ts', bytes: Buffer.from('A') }],
    links: [], unreadFiles: ['app/setup.js'], unreadFolders: [],
  });
  const fs = snapshot.callbacks as Callbacks;
  assert.equal(snapshot.root, root);
  assert.equal(fs.readFile(join(root, 'a.ts')), 'A');
  assert.match(fs.readFile(join(LIB, 'lib.es5.d.ts')), /interface Array/);
  assert.equal(fs.fileExists(join(root, 'none.ts')), false);
  assert.deepEqual(snapshot.missingReads(), []);
  assert.equal(fs.fileExists(join(root, 'setup.js')), true);
  assert.equal(fs.readFile(join(root, 'setup.js')), undefined);
  assert.equal(fs.readFile(join(root, 'none.ts')), undefined);
  assert.equal(fs.readFile(p.at('app/on-disk.ts')), undefined);
  assert.equal(fs.readFile(join(root, '../secret.ts')), undefined);
  assert.deepEqual(snapshot.missingReads(), [p.at('app/on-disk.ts'), join(root, '../secret.ts'), join(root, 'none.ts'), join(root, 'setup.js')].sort());
  snapshot.check();
  assert.deepEqual(p.snapshot.missingReads(), []);
});

test('gives a bundle link no bytes that were saved only under its target', (t) => {
  const p = project(t, {});
  const root = p.at('nowhere');
  const snapshot = new SourceSnapshot(root, LIB, {
    projectPath: '.',
    files: [{ path: 'real.ts', bytes: Buffer.from('R') }],
    links: [{ path: 'link.ts', target: 'real.ts' }], unreadFiles: ['link.ts'], unreadFolders: [],
  });
  const fs = snapshot.callbacks as Callbacks;
  assert.equal(fs.readFile(join(root, 'real.ts')), 'R');
  assert.equal(fs.readFile(join(root, 'link.ts')), undefined);
  assert.deepEqual(snapshot.missingReads(), [join(root, 'link.ts')]);
});

// Exchanges a file right after it was looked at, before it is opened.
// call: which question about the file the exchange follows.
function exchangeAfterStat(t: TestContext, file: string, exchange: () => void, call = 1) {
  const stat = fs.statSync;
  let seen = 0;
  patch(t, 'statSync', (path: string) => {
    const stats = stat(path);
    if (path === file && ++seen === call) {
      exchange();
    }
    return stats;
  });
}

const exchanges: [string, (p: ReturnType<typeof project>) => void][] = [
  ['a link that leads outside', (p) => { rmSync(p.at('app/d/a.ts')); p.link('app/d/a.ts', '../../outside.ts'); }],
  ['a pipe', (p) => { rmSync(p.at('app/d/a.ts')); execFileSync('/usr/bin/mkfifo', [p.at('app/d/a.ts')]); }],
  ['a folder', (p) => { rmSync(p.at('app/d/a.ts')); mkdirSync(p.at('app/d/a.ts')); }],
  ['nothing', (p) => rmSync(p.at('app/d/a.ts'))],
  ['a link in place of its folder', (p) => { rmSync(p.at('app/d'), { recursive: true }); p.link('app/d', '../away'); }],
];

for (const [name, exchange] of exchanges) {
  test(`gives no text of a file exchanged for ${name} before the read`, (t) => {
    const p = project(t, { 'app/d/a.ts': 'A', 'outside.ts': 'S', 'away/a.ts': 'S' });
    // The second question is the one about the real path, just before the read.
    exchangeAfterStat(t, p.at('app/d/a.ts'), () => exchange(p), 2);
    assert.equal(p.fs.readFile(p.at('app/d/a.ts')), undefined);
    assert.deepEqual(p.snapshot.contents().files, []);
    assert.throws(() => p.snapshot.check(), reason('SOURCE_CHANGED'));
  });
}

test('does not take a file exchanged during the last comparison, even with the same bytes', (t) => {
  const p = project(t, { 'app/a.ts': 'A', 'outside.ts': 'A' });
  p.fs.readFile(p.at('app/a.ts'));
  exchangeAfterStat(t, p.at('app/a.ts'), () => { rmSync(p.at('app/a.ts')); p.link('app/a.ts', '../outside.ts'); });
  assert.throws(() => p.snapshot.verifyUnchanged(), reason('SOURCE_CHANGED'));
});

test('reads a checked file, and refuses what is not that file', (t) => {
  const p = project(t, { 'app/a.ts': 'ABC' });
  p.link('app/l.ts', 'a.ts');
  execFileSync('/usr/bin/mkfifo', [p.at('app/pipe')]);
  assert.equal(readChecked(p.at('app/a.ts')).toString(), 'ABC');
  assert.equal(readChecked(p.at('app/a.ts'), 3).toString(), 'ABC');
  assert.throws(() => readChecked(p.at('app/a.ts'), 2), reason('INPUT_TOO_LARGE'));
  for (const path of ['app/l.ts', 'app/pipe', 'app/none', 'app']) assert.throws(() => readChecked(p.at(path)), reason('SOURCE_CHANGED'), path);
});

// The size is taken once: what is read is exactly that, or the run is refused.
for (const [name, first, then] of [
  ['grows', 4096, 8192], ['grows from empty', 0, 8192], ['shrinks', 4096, 100],
] as const) {
  test(`refuses a file that ${name} between the size check and the read`, (t) => {
    const p = project(t, { 'app/a.ts': 'x'.repeat(first) });
    const fstat = fs.fstatSync;
    patch(t, 'fstatSync', (fd: any) => {
      const stats = fstat(fd);
      writeFileSync(p.at('app/a.ts'), 'x'.repeat(then));
      return stats;
    });
    let read = 0;
    const readSync = fs.readSync;
    const mock = t.mock.method(fs, 'readSync', (...args: Parameters<typeof readSync>) => {
      const count = readSync(...args);
      read += count;
      return count;
    });
    syncBuiltinESMExports();
    t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
    assert.throws(() => readChecked(p.at('app/a.ts')), reason('SOURCE_CHANGED'));
    assert.equal(read, Math.min(then, first + 1));
  });
}

test('reads an empty file and one of exactly the limit, into a buffer of its own size', (t) => {
  const p = project(t, { 'app/empty.ts': '', 'app/a.ts': 'ABC' });
  assert.equal(readChecked(p.at('app/empty.ts'), 0).length, 0);
  const bytes = readChecked(p.at('app/a.ts'), 3);
  assert.equal(bytes.toString(), 'ABC');
  assert.ok(bytes.buffer.byteLength <= 4, `${bytes.buffer.byteLength}`);
});

test('refuses a recorded path that a bundle cannot hold', (t) => {
  const long = 'n'.repeat(247) + '.ts';
  const uses: [string, string, 'readFile' | 'fileExists' | 'directoryExists'][] = [
    ['saved file in a .saved folder', 'app/x.saved/a.ts', 'readFile'],
    ['unread file in a .saved folder', 'app/x.saved/a.ts', 'fileExists'],
    ['unread folder called .saved', 'app/x.saved', 'directoryExists'],
    ['long name', `app/${long}`, 'fileExists'],
    ['long folder name', `app/${'d'.repeat(250)}/a.ts`, 'readFile'],
    ['250 bytes in 125 characters', `app/${'é'.repeat(125)}`, 'fileExists'],
    ['text that is not Unicode', 'app/a\uD800.ts', 'fileExists'],
  ];
  for (const [name, path, question] of uses) {
    // Node writes a lone surrogate as U+FFFD, so this file answers for both names.
    const p = project(t, { [question === 'directoryExists' ? `${path}/f` : path.replace('\uD800', '\uFFFD')]: '' });
    p.snapshot.check();
    p.fs[question](p.at(path));
    assert.throws(() => p.snapshot.check(), reason('INVALID_PROJECT'), name);
    assert.notEqual(unsaveablePath(p.snapshot.contents()), undefined, name);
  }
});

test('accepts a file called .saved and a name of 249 bytes', (t) => {
  const p = project(t, { 'app/a.saved': '', [`app/${'é'.repeat(123)}.ts`]: '' });
  p.fs.fileExists(p.at('app/a.saved'));
  p.fs.readFile(p.at(`app/${'é'.repeat(123)}.ts`));
  p.snapshot.check();
  assert.equal(unsaveablePath(p.snapshot.contents()), undefined);
});

// Counts the characters that are measured in bytes.
function countScanned(t: TestContext) {
  let count = 0;
  const byteLength = Buffer.byteLength;
  t.mock.method(Buffer, 'byteLength', (text: string) => { count += text.length; return byteLength(text); });
  return () => count;
}

test('counts byte offsets as a count from the start would, in any order', (t) => {
  const parts = ['a', 'é', '€', '😀', '\r\n', '\uFEFF', ' '];
  // A fixed sequence, so a failure can be repeated.
  let seed = 1;
  const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
  for (const mark of ['', '\uFEFF']) {
    const text = 'x' + Array.from({ length: 2000 }, () => parts[random(parts.length)]).join('') + '😀';
    const p = project(t, { 'app/a.ts': mark + text });
    p.fs.readFile(p.at('app/a.ts'));
    const bytes = (offset: number) => Buffer.byteLength(mark) + Buffer.byteLength(text.slice(0, offset));
    const forward = Array.from({ length: text.length + 1 }, (_, i) => i);
    const jumps = Array.from({ length: 3000 }, () => random(text.length + 1));
    for (const offset of [...forward, ...forward.toReversed(), ...jumps]) {
      const position = p.snapshot.position(p.at('app/a.ts'), offset, offset);
      assert.deepEqual([position.startByte, position.endByte], [bytes(offset), bytes(offset)], `offset ${offset}`);
    }
  }
});

test('does not count a long comment again for every node behind it', (t) => {
  const comment = `/*${'é'.repeat(100_000)}*/`;
  const text = comment + 'x;'.repeat(1000);
  const p = project(t, { 'app/a.ts': text });
  p.fs.readFile(p.at('app/a.ts'));
  const scanned = countScanned(t);
  for (let i = 0; i < 1000; i++) p.snapshot.position(p.at('app/a.ts'), comment.length + 2 * i, comment.length + 2 * i + 2);
  // Also going back, as to the parent of a node.
  for (let i = 999; i >= 0; i--) p.snapshot.position(p.at('app/a.ts'), comment.length + 2 * i, text.length);
  assert.ok(scanned() < 5_000_000, `scanned ${scanned()}`);
});

test('lists files and links sorted by path, in whatever order they were asked for', (t) => {
  const p = project(t, { 'app/a.ts': '', 'app/b.ts': '' });
  p.link('app/k.ts', 'a.ts');
  p.link('app/l.ts', 'b.ts');
  for (const path of ['app/b.ts', 'app/a.ts']) p.fs.readFile(p.at(path));
  for (const path of ['app/l.ts', 'app/k.ts']) p.fs.realpath(p.at(path));
  const { files, links } = p.snapshot.contents();
  assert.deepEqual(files.map((f) => f.path), ['a.ts', 'b.ts']);
  assert.deepEqual(links.map((l) => l.path), ['k.ts', 'l.ts']);
});

test('gives no contents of a name that only contains a listed extension', (t) => {
  const p = project(t, { 'app/a.json.bak': SECRET, 'app/b.ts~': SECRET });
  for (const path of ['app/a.json.bak', 'app/b.ts~']) assert.equal(p.fs.readFile(p.at(path)), undefined, path);
});

test('leaves no descriptor open, after a read or a refusal', (t) => {
  const p = project(t, { 'app/a.ts': 'A' });
  execFileSync('/usr/bin/mkfifo', [p.at('app/pipe')]);
  const open = () => fs.readdirSync('/proc/self/fd').length;
  const before = open();
  for (let i = 0; i < 20; i++) {
    readChecked(p.at('app/a.ts'));
    assert.throws(() => readChecked(p.at('app/pipe')), reason('SOURCE_CHANGED'));
  }
  assert.equal(open(), before);
});

test('takes a socket, or a file in place of a folder, for an exchange', async (t) => {
  const p = project(t, { 'app/a.ts': '' });
  // The address of a socket is short, so it is made from inside its folder.
  const server = createServer();
  t.after(() => server.close());
  const cwd = process.cwd();
  process.chdir(p.at('app'));
  try {
    await new Promise<void>((done) => server.listen('socket', done));
  } finally {
    process.chdir(cwd);
  }
  for (const path of ['app/socket', 'app/a.ts/x']) assert.throws(() => readChecked(p.at(path)), reason('SOURCE_CHANGED'), path);
});

test('a bundle knows the folders and kinds that only its links show', (t) => {
  const root = project(t, {}).at('nowhere');
  const snapshot = new SourceSnapshot(root, LIB, {
    projectPath: '.',
    files: [],
    links: [{ path: 'deep/link', target: 'other/place/dir' }, { path: 'to-folder', target: 'empty' }],
    unreadFiles: [],
    unreadFolders: ['empty'],
  });
  const fs = snapshot.callbacks as Callbacks;
  // Folders above a link and above its target, also listed.
  for (const path of ['deep', 'other', 'other/place']) assert.equal(fs.directoryExists(join(root, path)), true, path);
  assert.deepEqual(fs.getAccessibleEntries(join(root, 'deep')).files, ['link']);
  // A link to a known folder is a folder.
  assert.equal(fs.directoryExists(join(root, 'to-folder')), true);
});

test('counts no missing read for the library, or without a bundle', (t) => {
  const p = project(t, {});
  const snapshot = new SourceSnapshot(p.at('nowhere'), LIB, { projectPath: '.', files: [], links: [], unreadFiles: [], unreadFolders: [] });
  (snapshot.callbacks as Callbacks).readFile(join(LIB, 'lib.none.d.ts'));
  assert.deepEqual(snapshot.missingReads(), []);
  p.fs.readFile(p.at('app/none.ts'));
  assert.deepEqual(p.snapshot.missingReads(), []);
});

test('counts as refused: a pipe asked by name, a name that is not UTF-8, a passing fault; not a socket that is only listed', async (t) => {
  const p = project(t, { 'app/d/a.ts': '', 'app/e/a.ts': '' });
  execFileSync('mkfifo', [p.at('app/d/pipe.ts')]);
  writeFileSync(Buffer.concat([Buffer.from(p.at('app/e/')), Buffer.from([0xff, 0x2e, 0x74, 0x73])]), '');
  p.fs.getAccessibleEntries(p.at('app/d'));
  assert.equal(p.fs.fileExists(p.at('app/d/none.ts')), false);
  assert.deepEqual(p.snapshot.refusedPaths(), []);
  assert.equal(p.fs.fileExists(p.at('app/d/pipe.ts')), false);
  assert.deepEqual(p.snapshot.refusedPaths(), [p.at('app/d/pipe.ts')]);
  p.fs.getAccessibleEntries(p.at('app/e'));
  assert.deepEqual(p.snapshot.refusedPaths(), [p.at('app/d/pipe.ts'), p.at('app/e/\uFFFD.ts')]);

  const faulty = project(t, { 'app/a.ts': '', 'app/b.ts': '' });
  const real = fs.statSync;
  for (const [name, code] of [['app/a.ts', 'EIO'], ['app/b.ts', 'EACCES']] as const) {
    const mock = t.mock.method(fs, 'statSync', () => {
      throw Object.assign(new Error('fault'), { code });
    });
    syncBuiltinESMExports();
    assert.equal(faulty.fs.fileExists(faulty.at(name)), false);
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(fs.statSync, real);
  assert.deepEqual(faulty.snapshot.refusedPaths(), [faulty.at('app/a.ts')]);
});

test('refuses a listed name that may stand for two files or folders', (t) => {
  const p = project(t, { 'app/d/\uFFFD.d.ts': '', 'app/e/\uFFFD/f.ts': '' });
  // Listed as the same text as the name beside it, so only one of the two would be seen.
  writeFileSync(Buffer.concat([Buffer.from(p.at('app/d/')), Buffer.from([0xff]), Buffer.from('.d.ts')]), '');
  mkdirSync(Buffer.concat([Buffer.from(p.at('app/e/')), Buffer.from([0xff])]));
  for (const folder of ['app/d', 'app/e']) {
    assert.deepEqual(p.fs.getAccessibleEntries(p.at(folder)), { files: [], directories: [], symlinks: [] }, folder);
  }
  assert.deepEqual(p.snapshot.refusedPaths(), [p.at('app/d/\uFFFD.d.ts'), p.at('app/e/\uFFFD')]);
});

test('the kernel decides whether a path exists', (t) => {
  const p = project(t, { 'app/end/f.ts': '', 'app/dir/x.ts': '', 'app/last/g.ts': '' });
  // Three chains of 15 links: realpath resolves the whole path, the kernel stops at 40 links. A path that exists
  // goes through one chain only: under load the kernel can count the links of a lookup twice, and gave ELOOP
  // for a chain of 30.
  for (let i = 0; i < 15; i++) {
    symlinkSync(i < 14 ? `a${i + 1}` : 'dir', p.at(`app/a${i}`));
    symlinkSync(i < 14 ? `b${i + 1}` : '../end', p.at(`app/dir/b${i}`));
    symlinkSync(i < 14 ? `c${i + 1}` : '../last', p.at(`app/end/c${i}`));
  }
  symlinkSync('nowhere.ts', p.at('app/dangling.ts'));
  assert.equal(p.fs.fileExists(p.at('app/a0/x.ts')), true);
  assert.equal(p.fs.fileExists(p.at('app/dir/b0/f.ts')), true);
  assert.equal(p.fs.fileExists(p.at('app/end/c0/g.ts')), true);
  for (const name of ['app/a0/b0/c0/g.ts', 'app/dangling.ts', 'app/none.ts']) {
    assert.equal(p.fs.fileExists(p.at(name)), false, name);
  }
  assert.deepEqual(p.snapshot.refusedPaths(), []);
  // A name that lost bytes on its way: what it stood for may exist.
  assert.equal(p.fs.fileExists(p.at('app/\uFFFD.ts')), false);
  assert.deepEqual(p.snapshot.refusedPaths(), [p.at('app/\uFFFD.ts')]);
});

test('counts a refused path again after a question of its own, also after one that throws', (t) => {
  const p = project(t, { 'app/a.ts': '', 'x.ts': '', 'y.ts': '', 'z.ts': '' });
  p.snapshot.own(() => p.fs.fileExists(p.at('x.ts')));
  p.fs.fileExists(p.at('y.ts'));
  assert.throws(() => p.snapshot.own(() => { throw new Error('fault'); }), /fault/);
  p.fs.fileExists(p.at('z.ts'));
  assert.deepEqual(p.snapshot.refusedPaths(), [p.at('y.ts'), p.at('z.ts')]);
});

test('keeps at most 10,000 refused paths of at most 4,096 bytes, and fails instead', (t) => {
  const many = project(t, { 'app/a.ts': '' });
  for (let i = 0; i < 10_000; i++) many.fs.fileExists(many.at(`x${i}.ts`));
  // With the list full, a path that is known already still does not count.
  many.fs.fileExists(many.at('x0.ts'));
  many.snapshot.check();
  many.fs.fileExists(many.at('x10000.ts'));
  assert.equal(many.snapshot.refusedPaths().length, 10_000);
  assert.throws(() => many.snapshot.check(), { reasonCode: 'INVALID_PROJECT', message: /more than 10000 paths/ });
  // A path that is known already does not count again.
  const same = project(t, { 'app/a.ts': '' });
  for (let i = 0; i <= 10_000; i++) same.fs.fileExists(same.at('x.ts'));
  same.snapshot.check();

  // Counted in bytes: 2,000 characters of three bytes each.
  const wide = project(t, { 'app/a.ts': '' });
  wide.fs.fileExists(wide.at('\u20AC'.repeat(2000)));
  assert.throws(() => wide.snapshot.check(), { message: /longer than 4096 bytes/ });

  const long = project(t, { 'app/a.ts': '' });
  for (let i = 0; i < 100; i++) long.fs.fileExists(long.at(`${i}${'x'.repeat(1_000_000)}`));
  assert.deepEqual(long.snapshot.refusedPaths(), []);
  assert.throws(() => long.snapshot.check(), (error: SnapshotError) => {
    assert.match(error.message, /longer than 4096 bytes/);
    return error.message.length < 300;
  });
});

test('a path that is too long for the system is missing, as for the user', (t) => {
  const p = project(t, { 'app/a.ts': '' });
  assert.equal(p.fs.fileExists(p.at(`app/${'x'.repeat(300)}.ts`)), false);
  assert.deepEqual(p.snapshot.refusedPaths(), []);
});

test('names a file with "$&" in its name as it is', (t) => {
  const p = project(t, { 'app/$&.ts': Buffer.from([0xff]) });
  p.fs.readFile(p.at('app/$&.ts'));
  assert.throws(() => p.snapshot.check(), { message: 'not valid UTF-8: $&.ts' });
  const large = project(t, { 'app/$&.ts': 'export {};' });
  const mock = t.mock.method(fs, 'fstatSync', () => ({ isFile: () => true, size: 2 ** 30 }));
  syncBuiltinESMExports();
  large.fs.readFile(large.at('app/$&.ts'));
  mock.mock.restore();
  syncBuiltinESMExports();
  assert.throws(() => large.snapshot.check(), (error: SnapshotError) => error.message.startsWith('$&.ts is larger than '));
});

test('a saved source misses a saved file that is not there, not a link to a file of another kind', (t) => {
  const p = project(t, { 'app/j.js': '' });
  const saved = { projectPath: '.', files: [{ path: 'j.js', bytes: Buffer.from('') }], unreadFiles: ['a.ts'], unreadFolders: [], links: [{ path: 'k.ts', target: 'j.js' }] };
  const snapshot = new SourceSnapshot(p.at('app'), LIB, saved);
  const files = snapshot.callbacks as typeof p.fs;
  assert.equal(files.readFile(p.at('app/k.ts')), undefined);
  assert.deepEqual(snapshot.missingReads(), []);
  assert.equal(files.readFile(p.at('app/a.ts')), undefined);
  assert.deepEqual(snapshot.missingReads(), [p.at('app/a.ts')]);
});

// R-SEC-02 of the spec: an approved root, like the project, can only be read.
test('the compiler can neither write nor remove a file through the callbacks', (t) => {
  const { callbacks } = project(t, {}).snapshot;
  // "noop" makes the compiler drop what it would write or remove.
  assert.deepEqual([callbacks.writeFile, callbacks.removeFile], [serverFS.noop, serverFS.noop]);
});

// check() is asked after each step of the compiler, so its cost must not grow with the files that it has seen.
test('check() builds the saved contents again only when a path was added since it last passed', (t) => {
  const p = project(t, { 'app/a.ts': '', 'app/x.saved/b.ts': '' });
  p.fs.readFile(p.at('app/a.ts'));
  const built = t.mock.method(p.snapshot, 'contents');
  for (let i = 0; i < 3; i++) p.snapshot.check();
  p.fs.readFile(p.at('app/a.ts'));
  p.snapshot.check();
  assert.equal(built.mock.callCount(), 1);
  // A path that is added later is still checked, and its refusal stays.
  p.fs.readFile(p.at('app/x.saved/b.ts'));
  for (let i = 0; i < 2; i++) assert.throws(() => p.snapshot.check(), reason('INVALID_PROJECT'));
});
