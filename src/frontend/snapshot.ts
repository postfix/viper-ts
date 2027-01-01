import { lstatSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { serverFS, type FileSystemCallbacks } from 'typescript/fs';
import { sha256 } from '../hash.ts';
import { linked } from './links.ts';
import { readChecked, SnapshotError } from './read.ts';

export * from './read.ts';

// mark is the length of the byte order mark. at is the last position that was converted.
interface Entry { bytes: Buffer; sha256: string; text: string; mark: number; at: { utf16: number; byte: number } }

export interface SourcePosition { file: string; startByte: number; endByte: number; startUtf16: number; endUtf16: number }

// Design limit "Source files in the snapshot". The compiler's library files are not source files.
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;

// The most source files, and the most entries of folders, that a search of the project walks.
const MAX_SEARCHED_FILES = 5_000;
const SEARCHED = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const DECLARATION = /\.d(\.[^./]+)?\.[cm]?ts$/;
const MAX_WALKED = 500_000;

// Design limit "Paths that were not read, kept for one run".
const MAX_REFUSED = 10_000;
const MAX_REFUSED_BYTES = 4096;

// A path in a message.
export const shortPath = (path: string) => (path.length > 100 ? `...${path.slice(-100)}` : path);

interface Found { real: string; directory: boolean; size: number }

const inside = (path: string, folder: string) => path === folder || path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

// True when the path exists and is not known to lead to a place inside the folder.
function leads(path: string, folder: string): boolean {
  try {
    statSync(path);
  } catch {
    return false;
  }
  try {
    return !inside(kernelPath(path), folder);
  } catch {
    return true;
  }
}

// Errors of a lookup or a listing that the user's own build would get too. Any other one could make
// a passing fault of the disk look like a missing file.
const ABSENT = ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENAMETOOLONG'];
// A saved source has no error codes.
const passing = (error: unknown) => !ABSENT.includes((error as NodeJS.ErrnoException).code ?? 'ENOENT');

// The extensions that the compiler reads as source or configuration.
const extension = (path: string) => /\.(?:[cm]?[jt]s|[jt]sx|json)$/.exec(path)?.[0];

const utf8 = new TextDecoder('utf-8', { fatal: true });

// The real path as the kernel goes: through a link before a ".." that follows it, which
// realpathSync reads as text. Throws also for a path whose real path is not valid UTF-8.
export const kernelPath = (path: string) => utf8.decode(realpathSync.native(path, { encoding: 'buffer' }));

// What a bundle saved: source/, links.json and inputs.projectPath. SnapshotContents fits.
export interface SavedSource {
  projectPath: string;
  files: { path: string; bytes: Uint8Array }[];
  links: { path: string; target: string }[];
  unreadFiles: string[];
  unreadFolders: string[];
  // Paths of the project that lead outside it, which are not read and so have no other trace.
  outside?: string[];
  // A link that the search for source files met and does not follow, relative to the project folder.
  unsearchedLink?: string;
  // The roots outside the project that the host had approved and that were asked about, relative to the project.
  externalRoots?: string[];
  // The folder that source/ stands for. The repeat answers as at that folder, where nothing has to exist.
  absoluteBase?: string;
}

// Where the answers come from. Each may throw for a path that is not there.
interface Source {
  real(path: string): string;
  stat(path: string, real: string): { directory: boolean; size: number } | undefined;
  names(path: string, real: string): string[];
  isLink(path: string): boolean;
  // Nothing when there is no saved content.
  read(path: string, real: string, limit: number): Buffer | undefined;
}

const disk: Source = {
  real: (path) => kernelPath(path),
  stat: (_, real) => {
    const stats = statSync(real);
    // A pipe or a device would block or never end, so it counts as missing.
    return stats.isFile() || stats.isDirectory() ? { directory: stats.isDirectory(), size: stats.size } : undefined;
  },
  names: (_, real) => readdirSync(real),
  isLink: (path) => lstatSync(path).isSymbolicLink(),
  read: (_, real, limit) => readChecked(real, limit),
};

// The same answers from a bundle whose source/ stands for the folder base. Nothing exists on disk for it.
function savedSource(base: string, saved: SavedSource): Source {
  const at = (path: string) => resolve(base, path);
  const files = new Map(saved.files.map((file) => [at(file.path), Buffer.from(file.bytes)]));
  const links = new Map(saved.links.map((link) => [at(link.path), at(link.target)]));
  const present = new Set([...files.keys(), ...saved.unreadFiles.map(at)]);
  const folders = new Set(saved.unreadFolders.map(at));
  // A folder also exists when something recorded lies in it.
  for (const path of [...present, ...folders, ...links.keys(), ...links.values()]) {
    for (let folder = dirname(path); !folders.has(folder) && folder !== dirname(folder); folder = dirname(folder)) folders.add(folder);
  }
  const children = new Map<string, Set<string>>();
  for (const path of [...present, ...folders, ...links.keys()]) {
    const names = children.get(dirname(path)) ?? new Set();
    children.set(dirname(path), names.add(basename(path)));
  }
  const follow = linked(links);
  return {
    // Also inside a linked folder, as a disk answers, so that a bundle cannot leave such a pair out unseen.
    real: (path) => {
      if (!links.has(path) && !present.has(path) && !folders.has(path)) throw new Error('not saved');
      return follow(path);
    },
    stat: (path, real) => ({ directory: folders.has(path) || (!present.has(path) && folders.has(real)), size: files.get(path)?.length ?? 0 }),
    names: (path) => [...(children.get(path) ?? [])],
    isLink: (path) => links.has(path),
    read: (path) => files.get(path),
  };
}

// The first recorded path that a bundle cannot hold. A saved file gets ".saved" added to its name,
// and a line feed would make the text of a hash over several files ambiguous.
export function unsaveablePath({ projectPath, files, links, unreadFiles, unreadFolders }: SavedSource): string | undefined {
  const bad = (path: string, folder: boolean) => path.includes('\n') || !path.isWellFormed() || path.split('/').some((part, i, parts) =>
    Buffer.byteLength(part) > 249 || ((folder || i < parts.length - 1) && part.endsWith('.saved')));
  const others = [...files.map((file) => file.path), ...links.flatMap((link) => [link.path, link.target]), ...unreadFiles];
  return [projectPath, ...unreadFolders].find((path) => bad(path, true)) ?? others.find((path) => bad(path, false));
}

export class SourceSnapshot {
  readonly root: string;
  #libs: string[];
  #saved: Source | undefined;
  #missed = new Set<string>();
  #passed = -1;
  #files = new Map<string, Entry>();
  #realFiles = new Map<string, Entry>();
  #sourceBytes = 0;
  // The real path the compiler was given for each existing path, also when it is the path itself.
  #unsearched: string | undefined;
  #realPaths = new Map<string, string>();
  // Paths the compiler was told exist, and whether each is a folder.
  #told = new Map<string, boolean>();
  // What each listed folder showed, as JSON.
  #listings = new Map<string, string>();
  #refused = new Set<string>();
  #outside = new Set<string>();
  // Those that a saved source recorded. Only one that is asked about counts for this run.
  #savedOutside = new Set<string>();
  #own = false;
  // The approved roots outside the project, and those that a question was about.
  #external: string[] = [];
  #used = new Set<string>();
  #failure: SnapshotError | undefined;

  // With saved, only the compiler's library is read from disk. projectRoot then is the folder
  // projectPath inside any base folder, which stands for source/ and need not exist.
  constructor(projectRoot: string, compilerLibDir: string, saved?: SavedSource, externalRoots: readonly string[] = []) {
    this.root = saved ? resolve(projectRoot) : kernelPath(projectRoot);
    const approved = saved ? (saved.externalRoots ?? []).map((path) => resolve(this.root, path)) : externalRoots;
    // A root inside the project adds nothing.
    this.#external = approved.filter((path) => !inside(path, this.root));
    if (saved) {
      const up = saved.projectPath.split('/').filter((part) => part !== '.').map(() => '..');
      const base = resolve(this.root, ...up);
      this.#saved = savedSource(base, saved);
      for (const path of saved.outside ?? []) this.#savedOutside.add(resolve(base, path));
      this.#unsearched = saved.unsearchedLink;
    }
    this.#libs = [resolve(compilerLibDir), kernelPath(compilerLibDir)];
  }

  // The callbacks never throw, because the compiler process cannot report the reason. See check().
  readonly callbacks: FileSystemCallbacks = {
    readFile: (path) => this.#read(resolve(path))?.text,
    fileExists: (path) => this.#tell(resolve(path), false),
    directoryExists: (path) => this.#tell(resolve(path), true),
    getAccessibleEntries: (path) => this.#list(resolve(path)),
    realpath: (path) => {
      const asked = resolve(path);
      const real = this.#answer(this.#realPaths, asked, this.#lookup(asked)?.real);
      return real === undefined || real === asked ? path : real;
    },
    stat: serverFS.fakeStat,
    writeFile: serverFS.noop,
    removeFile: serverFS.noop,
  };

  // A question of Viper-TS itself about a target. What it is refused does not count against the
  // project; what it reads is recorded like anything else. Only for synchronous questions: the
  // compiler's arrive between turns of the event loop, so none of them can fall into this.
  own<T>(ask: () => T): T {
    this.#own = true;
    try {
      return ask();
    } finally {
      this.#own = false;
    }
  }

  // The approved roots that were asked about, as the receipt records them.
  externalRoots(): string[] {
    return [...this.#used].map((path) => relative(this.root, path)).sort();
  }

  // Whether a path of the project leads outside it. A saved source answers from what was recorded then.
  leadsOutside(path: string): boolean {
    const out = this.#saved ? this.#savedOutside.has(path) : leads(path, this.root);
    if (out) this.#outside.add(path);
    return out;
  }

  // Whether the files that are not yet read fit under the limit of source files, so that a search can refuse
  // its targets instead of reading them and ending the run.
  fits(paths: readonly string[]): boolean {
    let bytes = this.#sourceBytes;
    for (const path of paths) if (!this.#files.has(path)) bytes += this.#lookup(path, false)?.size ?? 0;
    return bytes <= MAX_SOURCE_BYTES;
  }

  // The JavaScript and TypeScript source files of the project folder, also those that the compiler does not
  // load, without declaration files. Folders named
  // node_modules and .git are left out, and links are not followed. Undefined when a folder cannot be listed
  // or there are too many. A link that leads to source files which the walk does not meet by their own paths is
  // given instead, by its name. The walk is not recorded: what a caller reads of it is.
  sourceFiles(): string[] | { link: string } | undefined {
    // A saved source holds no link that leads where nothing was read, so the bundle keeps its name.
    if (this.#saved && this.#unsearched !== undefined) return { link: this.#unsearched };
    const source = this.#from(this.root);
    const found: string[] = [];
    const folders = [this.root];
    let walked = 0;
    try {
      for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
        for (const name of source.names(folder, folder)) {
          if (++walked > MAX_WALKED) return undefined;
          const path = join(folder, name);
          if (name === 'node_modules' || name === '.git') continue;
          if (source.isLink(path)) {
            if (!this.#leadsToUnsearched(source, path)) continue;
            return { link: this.#unsearched = relative(this.root, path).split(sep).join('/') };
          }
          const stats = source.stat(path, path);
          if (stats?.directory) folders.push(path);
          else if (stats && SEARCHED.test(name) && !DECLARATION.test(name) && found.push(path) > MAX_SEARCHED_FILES) return undefined;
        }
      }
    } catch {
      return undefined;
    }
    return found.sort();
  }

  // Whether the link leads to a folder or a source file that the walk does not meet: outside the project folder,
  // or under a name that it leaves out. A link that leads nowhere has nothing to search.
  #leadsToUnsearched(source: Source, path: string): boolean {
    let real;
    let folder;
    try {
      real = source.real(path);
      folder = source.stat(path, real)?.directory;
    } catch {
      return false;
    }
    const met = inside(real, this.root) && !relative(this.root, real).split(sep).some((part) => part === 'node_modules' || part === '.git');
    if (met || folder === undefined) return false;
    return folder || (SEARCHED.test(real) && !DECLARATION.test(real));
  }

  check(): void {
    if (this.#failure) throw this.#failure;
    // The paths are only added to, so their count says whether the last answer still holds. Building the contents
    // costs time for every file, and check() follows each step of the compiler.
    const paths = this.#files.size + this.#realPaths.size + this.#told.size + this.#outside.size;
    if (paths === this.#passed) return;
    const bad = unsaveablePath(this.contents());
    if (bad !== undefined) throw new SnapshotError('INVALID_PROJECT', `a bundle cannot hold the path ${JSON.stringify(bad)}`);
    this.#passed = paths;
  }

  // Paths whose contents were asked for and are not in the bundle: a `bundle` difference.
  missingReads(): string[] {
    return [...this.#missed].sort();
  }

  refusedPaths(): string[] {
    return [...this.#refused].sort();
  }

  // Design "Projects that need files outside their own folder": the compiler was told that such a
  // path is missing, and can silently have taken another file.
  checkRefused(): void {
    const paths = this.refusedPaths();
    if (paths.length === 0) return;
    const more = paths.length > 3 ? ` and ${paths.length - 3} more` : '';
    const shown = paths.slice(0, 3).map((path) => shortPath(this.#name(path))).join(', ');
    throw new SnapshotError('INVALID_PROJECT', `the compiler asked for paths that are not read: ${shown}${more}`);
  }

  position(path: string, startUtf16: number, endUtf16: number): SourcePosition {
    const entry = this.#files.get(resolve(path));
    if (!entry || !(0 <= startUtf16 && startUtf16 <= endUtf16 && endUtf16 <= entry.text.length)) {
      throw new RangeError(`no range ${startUtf16}..${endUtf16} in ${path}`);
    }
    const start = this.#byte(entry, startUtf16);
    const end = this.#byte(entry, endUtf16);
    return { file: relative(this.root, resolve(path)), startByte: start, endByte: end, startUtf16, endUtf16 };
  }

  // Counts from the last converted position, or from the start when that is nearer, so that the
  // nodes behind a long comment do not count it again and again.
  #byte(entry: Entry, offset: number): number {
    const { text, mark } = entry;
    // Between the halves of a surrogate pair, the first half counts as the 3 bytes of U+FFFD.
    if ((text.charCodeAt(offset - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(offset) & 0xfc00) === 0xdc00) {
      return this.#byte(entry, offset - 1) + 3;
    }
    const { utf16, byte } = offset < Math.abs(offset - entry.at.utf16) ? { utf16: 0, byte: mark } : entry.at;
    const between = Buffer.byteLength(text.slice(Math.min(utf16, offset), Math.max(utf16, offset)));
    entry.at = { utf16: offset, byte: offset < utf16 ? byte - between : byte + between };
    return entry.at.byte;
  }

  // Reads every file again and looks up every link and path again. Call it after the last target.
  // It also refuses the run for a path that was refused, which the compiler can ask for until then.
  verifyUnchanged(): void {
    this.check();
    const changed = (path: string) => new SnapshotError('SOURCE_CHANGED', `changed during the run: ${this.#name(path)}`);
    for (const [path, entry] of this.#files) {
      const found = this.#lookup(path);
      if (!found || found.directory || found.size !== entry.bytes.length) throw changed(path);
      let hash;
      try {
        hash = sha256(this.#from(path).read(path, found.real, entry.bytes.length)!);
      } catch {
        throw changed(path);
      }
      if (hash !== entry.sha256) throw changed(path);
    }
    for (const [path, target] of this.#realPaths) {
      if (this.#lookup(path)?.real !== target) throw changed(path);
    }
    for (const [path, directory] of this.#told) {
      if (this.#lookup(path)?.directory !== directory) throw changed(path);
    }
    for (const [path] of this.#listings) {
      this.#list(path);
      if (this.#failure) throw this.#failure;
    }
    this.checkRefused();
  }

  // What the bundle saves. Paths are relative to the lowest folder that contains all of them.
  contents() {
    const own = (path: string) => !this.#inLibrary(path);
    const files = [...this.#files].filter(([path]) => own(path));
    const links = [...this.#realPaths].filter(([path, target]) => path !== target && own(path) && own(target));
    const shown = new Set<string>();
    for (const [path] of files) {
      for (let folder = dirname(path); !shown.has(folder) && folder !== dirname(folder); folder = dirname(folder)) shown.add(folder);
    }
    // Existing paths that no saved file shows. The project folder and its parents always exist.
    const unread = [...this.#told].filter(([path, directory]) =>
      own(path) && (directory ? !shown.has(path) && !inside(this.root, path) : !this.#files.has(path)));
    let base = this.root;
    // Only paths below the project folder: one that is written outside it is refused by its text alone.
    const out = [...this.#outside].filter((path) => inside(path, this.root));
    for (const path of [...files.map(([path]) => path), ...links.flat(), ...unread.map(([path]) => path)]) {
      while (!inside(path, base)) base = dirname(base);
    }
    const name = (path: string) => relative(base, path) || '.';
    const names = (folders: boolean) => unread.filter(([, directory]) => directory === folders).map(([path]) => name(path)).sort();
    // Sorted, because the compiler reads side by side and so in an order that differs from run to run.
    const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1);
    return {
      projectPath: name(this.root),
      files: files.map(([path, { bytes, sha256 }]) => ({ path: name(path), bytes, sha256 })).sort(byPath),
      links: links.map(([path, target]) => ({ path: name(path), target: name(target) })).sort(byPath),
      unreadFiles: names(false),
      unreadFolders: names(true),
      ...(out.length > 0 && { outside: out.map(name).sort() }),
      ...(this.#unsearched !== undefined && { unsearchedLink: this.#unsearched }),
      // Always: a project can depend on its place in ways that its files do not show as text, such as an
      // "include" that climbs out of the project folder and back by its name.
      absoluteBase: base,
    };
  }

  // The project chooses the paths, so only so many and so long ones are kept. Beyond that the run fails.
  #refuse(path: string): void {
    if (this.#own || this.#refused.has(path)) return;
    const long = Buffer.byteLength(path) > MAX_REFUSED_BYTES;
    if (!long && this.#refused.size < MAX_REFUSED) {
      this.#refused.add(path);
      return;
    }
    this.#failure ??= new SnapshotError('INVALID_PROJECT', long
      ? `a path longer than ${MAX_REFUSED_BYTES} bytes was not read: ${shortPath(this.#name(path))}`
      : `more than ${MAX_REFUSED} paths were not read`);
  }

  // How a path relative to the root is written in a message. The compiler joins a file URL to a
  // folder, so such a path can name folders above the project.
  written = (path: string) => path;

  // A path in a message, which must not name the folders above the project.
  #name(path: string): string {
    return this.written(relative(this.root, path) || '.');
  }

  #inLibrary(path: string): boolean {
    return this.#libs.some((lib) => inside(path, lib));
  }

  #changed(path: string): void {
    this.#failure ??= new SnapshotError('SOURCE_CHANGED', `changed during the run: ${this.#name(path)}`);
  }

  // The first answer about a path stays.
  #answer<T>(answers: Map<string, T>, path: string, now: T | undefined): T | undefined {
    const first = answers.get(path);
    if (first === undefined && now !== undefined) answers.set(path, now);
    return first ?? now;
  }

  // Answers an existence question and remembers a "yes".
  #tell(path: string, directory: boolean): boolean {
    return this.#answer(this.#told, path, this.#lookup(path)?.directory) === directory;
  }

  // A parent folder of the project or of an approved root. It exists for the compiler, but shows only what
  // #allowed lets through.
  #isParent(path: string): boolean {
    const bases = [this.root, ...this.#external];
    return !bases.some((base) => inside(path, base)) && bases.some((base) => inside(base, path));
  }

  #allowed(path: string): boolean {
    if (inside(path, this.root) || this.#inLibrary(path)) return true;
    if (this.#above(this.root, path)) return true;
    // An approved root is read like the project folder, with the packages above it.
    const root = this.#external.find((root) => inside(path, root) || this.#above(root, path));
    if (root !== undefined) this.#used.add(root);
    return root !== undefined;
  }

  // A node_modules folder or a package.json of a parent folder of the base.
  #above(base: string, path: string): boolean {
    for (let folder = base; folder !== dirname(folder); ) {
      folder = dirname(folder);
      if (inside(path, join(folder, 'node_modules')) || path === join(folder, 'package.json')) return true;
    }
    return false;
  }

  #from(path: string): Source {
    return this.#saved && !this.#inLibrary(path) ? this.#saved : disk;
  }

  // Every callback asks here, so each sees when the disk no longer agrees with an earlier answer.
  // A path that was only ever missing is not remembered.
  #lookup(path: string, asked = true): Found | undefined {
    const found = this.#probe(path, asked);
    const directory = this.#told.get(path) ?? (this.#files.has(path) ? false : undefined);
    const real = this.#realPaths.get(path);
    if ((directory !== undefined && found?.directory !== directory) || (real !== undefined && found?.real !== real)) this.#changed(path);
    return found;
  }

  // The only place that asks what a path is. Nothing outside the allowed folders is looked at
  // unless a link inside them leads there, and then only to refuse it.
  // asked: the compiler names the path, it does not only meet it in a listing.
  #probe(path: string, asked: boolean): Found | undefined {
    if (this.#isParent(path)) return { real: path, directory: true, size: 0 };
    if (this.#allowed(path)) {
      const source = this.#from(path);
      // On the disk the kernel says first whether the path exists, as it does for tsc. realpath
      // differs: it has its own limits for links and length, and loses names that are not UTF-8.
      if (source === disk) {
        try {
          statSync(path);
        } catch (error) {
          // A name with this mark lost bytes on its way, so what it stood for may exist.
          if (passing(error) || path.includes('\uFFFD')) this.#refuse(path);
          return undefined;
        }
      }
      try {
        const real = source.real(path);
        if (this.#allowed(real) || this.#isParent(real)) {
          const stats = source.stat(path, real);
          // Something is there that is not read, such as a pipe.
          if (!stats && asked) this.#refuse(path);
          return stats && { real, ...stats };
        }
      } catch (error) {
        // What the kernel found but cannot be named is refused. A saved source has no such path.
        if (source === disk) this.#refuse(path);
        return undefined;
      }
    }
    this.#refuse(path);
    return undefined;
  }

  // A file is read once, also when the compiler asks for it under two paths through a link.
  // Each path is saved, so each counts against the limit.
  #read(path: string): Entry | undefined {
    const entry = this.#entry(path);
    // Nothing is missing where a disk would not have read either.
    if (entry === undefined && this.#saved && !this.#inLibrary(path)) this.#missed.add(path);
    return entry ?? undefined;
  }

  // null: a file of another kind than the path asks for, which is never read.
  #entry(path: string): Entry | null | undefined {
    const known = this.#files.get(path);
    if (known) return known;
    const found = this.#lookup(path);
    if (!found || found.directory) return undefined;
    // Contents only of a file that really is what was asked for. Otherwise a link such as src/x.ts to
    // ../.env, or "extends": "./.env", would put the user's secrets into the bundle.
    const asked = extension(path);
    if (asked === undefined || extension(found.real) !== asked) {
      this.#refuse(path);
      return null;
    }
    const counted = !this.#inLibrary(path);
    // Checked before the read, so an oversized file is never held in memory, and after it, in case the file grew.
    if (counted && !this.#fits(found.size, path)) return undefined;
    // A bundle holds the bytes under each path that was read, not under the real path.
    const source = this.#from(path);
    const key = source === disk ? found.real : path;
    const limit = counted ? MAX_SOURCE_BYTES - this.#sourceBytes : Infinity;
    const entry = this.#realFiles.get(key) ?? this.#load(source, path, found.real, key, limit);
    if (!entry || (counted && !this.#fits(entry.bytes.length, path))) return undefined;
    if (counted) this.#sourceBytes += entry.bytes.length;
    this.#files.set(path, entry);
    return entry;
  }

  #fits(size: number, path: string): boolean {
    if (this.#sourceBytes + size <= MAX_SOURCE_BYTES) return true;
    this.#failure ??= new SnapshotError('INPUT_TOO_LARGE', `source files exceed ${MAX_SOURCE_BYTES} bytes at ${this.#name(path)}`);
    return false;
  }

  #load(source: Source, path: string, real: string, key: string, limit: number): Entry | undefined {
    let bytes;
    try {
      bytes = source.read(path, real, limit);
    } catch (error) {
      this.#failure ??= error instanceof SnapshotError
        ? new SnapshotError(error.reasonCode, error.message.replace(real, () => this.#name(real)))
        : new SnapshotError('INVALID_PROJECT', `cannot read ${this.#name(real)}: ${(error as NodeJS.ErrnoException).code}`);
      return undefined;
    }
    if (!bytes) return undefined;
    try {
      // The decoder drops a byte order mark.
      const mark = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
      const entry = { bytes, sha256: sha256(bytes), text: utf8.decode(bytes), mark, at: { utf16: 0, byte: mark } };
      this.#realFiles.set(key, entry);
      return entry;
    } catch {
      this.#failure ??= new SnapshotError('INVALID_PROJECT', `not valid UTF-8: ${this.#name(real)}`);
      return undefined;
    }
  }

  // Such a link, for example README.md -> ../README.md, is left out of a listing: the compiler
  // can read no file of that name. It is refused only when the compiler asks for it by name.
  #leadsToFileOutside(path: string): boolean {
    try {
      const source = this.#from(path);
      const real = source.real(path);
      return !this.#allowed(real) && !this.#isParent(real) && source.stat(path, real)?.directory === false;
    } catch {
      return false;
    }
  }

  #list(path: string) {
    const files: string[] = [];
    const directories: string[] = [];
    const symlinks: string[] = [];
    const folder = this.#lookup(path);
    if (folder?.directory) {
      this.#answer(this.#told, path, true);
      let names = ['node_modules', 'package.json'];
      // By the real folder, so that a link to a parent folder shows no more than the parent itself.
      if (this.#isParent(folder.real)) {
        // It hides the names, so a pattern such as "../*.ts" silently matches nothing.
        this.#refuse(path);
      } else {
        try {
          // Only names that may be read, for example none inside a parent folder called package.json.
          const all = this.#from(path).names(path, folder.real);
          names = all.filter((name) => this.#allowed(join(folder.real, name))).sort();
          // The folder only, never a name that it hides.
          if (names.length < all.length) this.#refuse(path);
        } catch (error) {
          names = []; // A folder that cannot be listed counts as empty.
          if (passing(error)) this.#refuse(path);
        }
      }
      for (const name of names) {
        const child = join(path, name);
        // A name that is not valid UTF-8 comes back with this mark. Another name of the folder may
        // read the same, and then one of the two would be left out without a word.
        if (name.includes('\uFFFD')) {
          this.#refuse(child);
          continue;
        }
        if (extension(child) === undefined && this.#leadsToFileOutside(child)) continue;
        const kind = this.#answer(this.#told, child, this.#lookup(child, false)?.directory);
        if (kind === undefined) continue;
        (kind ? directories : files).push(name);
        try {
          if (this.#from(child).isLink(child)) symlinks.push(name);
        } catch {
          // Gone since the lookup.
        }
      }
    }
    const now = JSON.stringify({ files, directories, symlinks });
    const first = this.#answer(this.#listings, path, now)!;
    if (first !== now) this.#changed(path);
    return JSON.parse(first) as { files: string[]; directories: string[]; symlinks: string[] };
  }
}
