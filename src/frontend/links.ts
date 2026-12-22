// A part of a path, and where its link leads when there is one.
interface Folder { next: Map<string, Folder>; to?: string }

const parts = (path: string) => path.split("/").filter(Boolean);

// Where the recorded links of a bundle lead: the longest one on the way to a path gives its real path, also
// for a path inside a linked folder. One link only, because a target leads through none: see bundle.ts.
// Paths begin with "/".
export function linked(links: Iterable<readonly [string, string]>): (path: string) => string {
  const root: Folder = { next: new Map() };
  for (const [path, target] of links) {
    let folder = root;
    for (const name of parts(path)) {
      let next = folder.next.get(name);
      if (!next) folder.next.set(name, (next = { next: new Map() }));
      folder = next;
    }
    folder.to = target;
  }
  return (path) => {
    const names = parts(path);
    let folder: Folder | undefined = root;
    let found: { to: string; rest: number } | undefined;
    for (let i = 0; folder; folder = folder.next.get(names[i++]!)) {
      if (folder.to !== undefined) found = { to: folder.to, rest: i };
      if (i === names.length) break;
    }
    if (!found) return path;
    const rest = names.slice(found.rest).join("/");
    if (!rest) return found.to;
    return `${found.to === "/" ? "" : found.to}/${rest}`;
  };
}
