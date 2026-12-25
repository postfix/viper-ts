// The work of a function, counted instead of timed: how often V8 runs each function and block of one module,
// plus the elements that array methods and iterators go through. The same on a loaded computer as on an idle one.
import { Session } from "node:inspector/promises";

const SCANS = ["includes", "indexOf", "lastIndexOf", "find", "findIndex", "some", "every", "filter", "slice", "concat"];

// `module` is loaded again, so that V8 counts its blocks from the start: call the function of `loaded`.
export async function counting<M>(module: URL) {
  const session = new Session();
  session.connect();
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  const url = `${module.href}?steps`;
  const loaded = (await import(url)) as M;
  // Also resets the counts.
  const take = async () => {
    const { result } = await session.post("Profiler.takePreciseCoverage");
    let blocks = 0;
    for (const script of result) {
      if (script.url === url) for (const { ranges } of script.functions) for (const { count } of ranges) blocks += count;
    }
    return blocks;
  };
  async function steps(work: () => void): Promise<number> {
    let elements = 0;
    const restore: (() => void)[] = [];
    const replace = (of: any, name: string, cost: (self: any) => number) => {
      const real = of[name];
      of[name] = function (this: unknown, ...args: unknown[]) {
        elements += cost(this);
        return Reflect.apply(real, this, args);
      };
      restore.push(() => (of[name] = real));
    };
    await take();
    try {
      for (const name of SCANS) replace(Array.prototype, name, (array) => array.length);
      for (const collection of [[], new Set(), new Map()]) {
        replace(Object.getPrototypeOf(collection[Symbol.iterator]()), "next", () => 1);
      }
      work();
    } finally {
      for (const back of restore.reverse()) back();
    }
    return elements + (await take());
  }
  return { loaded, steps, close: () => session.disconnect() };
}
