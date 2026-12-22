import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { serverFS, type FileSystemCallbacks } from 'typescript/fs';
import { sha256 } from '../hash.ts';

export type SnapshotReasonCode = 'INVALID_PROJECT' | 'INPUT_TOO_LARGE' | 'SOURCE_CHANGED';

export class SnapshotError extends Error {
  readonly reasonCode: SnapshotReasonCode;

  constructor(reasonCode: SnapshotReasonCode, message: string) {
    super(message);
    this.reasonCode = reasonCode;
  }
}

interface Entry { bytes: Buffer; sha256: string; text: string }

export interface SourcePosition { file: string; startByte: number; endByte: number; startUtf16: number; endUtf16: number }

// Design limit "Source files in the snapshot". The compiler's library files are not source files.
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;

interface Found { real: string; directory: boolean; size: number }

const inside = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

const utf8 = new TextDecoder('utf-8', { fatal: true });

export class SourceSnapshot {
  readonly root: string;
  #libs: string[];
  #files = new Map<string, Entry>();
  #realFiles = new Map<string, Entry>();
  #sourceBytes = 0;
  #links = new Map<string, string>();
  #refused = new Set<string>();
  #failure: SnapshotError | undefined;

  constructor(projectRoot: string, compilerLibDir: string) {
    this.root = realpathSync(projectRoot);
    this.#libs = [resolve(compilerLibDir), realpathSync(compilerLibDir)];
  }

  // The callbacks never throw, because the compiler process cannot report the reason. See check().
  readonly callbacks: FileSystemCallbacks = {
    readFile: (path) => this.#read(resolve(path))?.text,
    fileExists: (path) => {
      const found = this.#lookup(resolve(path));
      return found !== undefined && !found.directory;
    },
    directoryExists: (path) => this.#lookup(resolve(path))?.directory ?? false,
    getAccessibleEntries: (path) => this.#list(resolve(path)),
    realpath: (path) => {
      const asked = resolve(path);
      const real = this.#lookup(asked)?.real;
      if (real === undefined || real === asked) return path;
      this.#links.set(asked, real);
      return real;
    },
    stat: serverFS.fakeStat,
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };

  check(): void {
    if (this.#failure) throw this.#failure;
  }

  refusedPaths(): string[] {
    return [...this.#refused].sort();
  }

  position(path: string, startUtf16: number, endUtf16: number): SourcePosition {
    const entry = this.#files.get(resolve(path));
    if (!entry || !(0 <= startUtf16 && startUtf16 <= endUtf16 && endUtf16 <= entry.text.length)) {
      throw new RangeError(`no range ${startUtf16}..${endUtf16} in ${path}`);
    }
    // The decoder drops a byte order mark, so the difference in length is the mark.
    const mark = entry.bytes.length - Buffer.byteLength(entry.text);
    const byte = (offset: number) => mark + Buffer.byteLength(entry.text.slice(0, offset));
    return { file: relative(this.root, resolve(path)), startByte: byte(startUtf16), endByte: byte(endUtf16), startUtf16, endUtf16 };
  }

  // Reads every file again. Call it after the last target.
  verifyUnchanged(): void {
    this.check();
    for (const [path, entry] of this.#files) {
      const found = this.#lookup(path);
      if (!found || found.directory || found.size !== entry.bytes.length || this.#attempt(path, () => sha256(readFileSync(found.real))) !== entry.sha256) {
        throw new SnapshotError('SOURCE_CHANGED', `changed during the run: ${path}`);
      }
    }
  }

  // What the bundle saves. Paths are relative to the lowest folder that contains all of them.
  contents() {
    const own = (path: string) => !this.#libs.some((lib) => inside(path, lib));
    const files = [...this.#files].filter(([path]) => own(path));
    const links = [...this.#links].filter(([path]) => own(path));
    let base = this.root;
    for (const path of [...files.map(([path]) => path), ...links.flat()]) {
      while (!inside(path, base)) base = dirname(base);
    }
    const name = (path: string) => relative(base, path) || '.';
    return {
      projectPath: name(this.root),
      files: files.map(([path, { bytes, sha256 }]) => ({ path: name(path), bytes, sha256 })),
      links: links.map(([path, target]) => ({ path: name(path), target: name(target) })),
    };
  }

  // A parent folder of the project. It exists for the compiler, but shows only what #allowed lets through.
  #isParent(path: string): boolean {
    return path !== this.root && inside(this.root, path);
  }

  #allowed(path: string): boolean {
    if (inside(path, this.root) || this.#libs.some((lib) => inside(path, lib))) return true;
    for (let folder = this.root; folder !== dirname(folder); ) {
      folder = dirname(folder);
      if (inside(path, join(folder, 'node_modules')) || path === join(folder, 'package.json')) return true;
    }
    return false;
  }

  // The only place that asks the disk what a path is. Nothing outside the allowed folders is looked at
  // unless a link inside them leads there, and then only to refuse it.
  #lookup(path: string): Found | undefined {
    if (this.#isParent(path)) return { real: path, directory: true, size: 0 };
    let real: string | undefined;
    if (this.#allowed(path)) {
      try {
        real = realpathSync(path);
      } catch {
        return undefined;
      }
      if (this.#allowed(real) || this.#isParent(real)) {
        const stats = statSync(real);
        // A pipe or a device would block or never end, so it counts as missing.
        return stats.isFile() || stats.isDirectory() ? { real, directory: stats.isDirectory(), size: stats.size } : undefined;
      }
    }
    this.#refused.add(path);
    return undefined;
  }

  #attempt<T>(path: string, read: () => T): T | undefined {
    try {
      return read();
    } catch (error) {
      this.#failure ??= new SnapshotError('INVALID_PROJECT', `cannot read ${path}: ${(error as NodeJS.ErrnoException).code}`);
      return undefined;
    }
  }

  // A file is read once, also when the compiler asks for it under two paths through a link.
  #read(path: string): Entry | undefined {
    const known = this.#files.get(path);
    if (known) return known;
    const found = this.#lookup(path);
    if (!found || found.directory) return undefined;
    const entry = this.#realFiles.get(found.real) ?? this.#load(found);
    if (entry) this.#files.set(path, entry);
    return entry;
  }

  #load({ real, size }: Found): Entry | undefined {
    if (!this.#libs.some((lib) => inside(real, lib))) {
      // Checked before the read, so an oversized file is never held in memory.
      if (this.#sourceBytes + size > MAX_SOURCE_BYTES) {
        this.#failure ??= new SnapshotError('INPUT_TOO_LARGE', `source files exceed ${MAX_SOURCE_BYTES} bytes at ${real}`);
        return undefined;
      }
      this.#sourceBytes += size;
    }
    const bytes = this.#attempt(real, () => readFileSync(real));
    if (!bytes) return undefined;
    try {
      const entry = { bytes, sha256: sha256(bytes), text: utf8.decode(bytes) };
      this.#realFiles.set(real, entry);
      return entry;
    } catch {
      this.#failure ??= new SnapshotError('INVALID_PROJECT', `not valid UTF-8: ${real}`);
      return undefined;
    }
  }

  #list(path: string) {
    const files: string[] = [];
    const directories: string[] = [];
    const symlinks: string[] = [];
    const folder = this.#lookup(path);
    if (folder?.directory) {
      const names = this.#isParent(path)
        ? ['node_modules', 'package.json']
        : (this.#attempt(path, () => readdirSync(folder.real).sort()) ?? []);
      for (const name of names) {
        const child = join(path, name);
        const found = this.#lookup(child);
        if (!found) continue;
        (found.directory ? directories : files).push(name);
        if (lstatSync(child).isSymbolicLink()) symlinks.push(name);
      }
    }
    return { files, directories, symlinks };
  }
}
