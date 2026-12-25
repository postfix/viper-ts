// Random functions with `++`, `--` and compound assignments, each also in the long form with `=`. A seed gives
// the same functions each time.
import type { Controlled } from './controlled.ts';

export type Cell<T> = { value: T };
export type Argument = bigint | number | boolean | Cell<bigint | number>;

export interface RandomFunctions {
  /** The source with the short forms, and the same with `=`. */
  short: string;
  long: string;
  /** Of `bump` and then of each function. */
  contracts: Controlled[];
  functions: { name: string; inputs: Argument[][] }[];
}

// A small generator of numbers in [0, n).
function random(seed: number) {
  let state = seed >>> 0;
  return (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
}

export function randomFunctions(
  type: 'bigint' | 'number', count: number, seed: number,
  // A proof of a result needs invariants that a random loop does not have, so the backend test has no loops.
  { loops: withLoops = true, calls = true }: { loops?: boolean; calls?: boolean } = {},
): RandomFunctions {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[next(list.length)]!;
  const of = (n: number) => (type === 'bigint' ? `${n}n` : `${n}`);
  const values: (bigint | number)[] = type === 'bigint' ? [-7n, -1n, 0n, 1n, 2n, 5n] : [-7.5, -0, 0, 1, 0.1, NaN, Infinity];
  const targets = ['x', 'n', 'a.value', 'b.value'];
  const atom = () => pick(['x', 'n', 'm', 'a.value', 'b.value', of(0), of(1), of(3)]);
  const terms = [atom, atom, () => `${atom()} ${pick(['+', '-', '*'])} ${atom()}`];
  if (calls) terms.push(() => `bump(${pick(['a', 'b'])})`);
  const right = () => pick(terms)();

  // One statement or update, in both forms.
  function update(): [string, string] {
    if (next(6) === 0) {
      const operator = pick(['&&', '||']);
      // TypeScript refuses a comparison of two literals that differ, so a variable stands on the left.
      const value = `${pick(['x', 'n', 'm', 'a.value'])} ${pick(['<', '>', '==='])} ${atom()}`;
      return [`p ${operator}= ${value}`, `p = p ${operator} (${value})`];
    }
    const target = pick(targets);
    if (next(3) === 0) {
      const sign = pick(['+', '-']);
      return [next(2) ? `${target}${sign}${sign}` : `${sign}${sign}${target}`, `${target} = ${target} ${sign} ${of(1)}`];
    }
    const operator = pick(type === 'bigint' ? ['+', '-', '*', '/', '%'] : ['+', '-', '*', '/']);
    const value = right();
    return [`${target} ${operator}= ${value}`, `${target} = ${target} ${operator} (${value})`];
  }

  const shorts: string[] = [];
  const longs: string[] = [];
  const contracts: Controlled[] = [{ symbol: 'bump', effects: ['w p.value'] }];
  const functions: RandomFunctions['functions'] = [];
  for (let k = 0; k < count; k++) {
    const name = `r${k}`;
    const short: string[] = [];
    const long: string[] = [];
    const add = (one: string, other: string = one) => {
      short.push(one);
      long.push(other);
    };
    let loops = 0;
    add(`let x = ${atom() === 'n' ? 'n' : 'm'};`);
    for (let s = 2 + next(5); s > 0; s--) {
      const [one, other] = update();
      switch (next(4)) {
        case 0: {
          const [alternative, longAlternative] = update();
          const condition = next(2) ? 'p' : `x < ${atom()}`;
          add(`if (${condition}) { ${one}; } else { ${alternative}; }`, `if (${condition}) { ${other}; } else { ${longAlternative}; }`);
          break;
        }
        case 1: {
          if (!withLoops || loops === 1) {
            add(`${one};`, `${other};`);
            break;
          }
          loops++;
          const head = `let i = ${of(0)}; i < ${of(3)}`;
          add(`for (${head}; i++) { ${one}; }`, `for (${head}; i = i + ${of(1)}) { ${other}; }`);
          break;
        }
        default: add(`${one};`, `${other};`);
      }
    }
    add('if (p) { x++; }', `if (p) { x = x + ${of(1)}; }`);
    add('return x + n + a.value + b.value;');
    const whole = (body: string[]) =>
      `export function ${name}(a: Cell, b: Cell, n: ${type}, m: ${type}, p: boolean): ${type} {\n  ${body.join('\n  ')}\n}\n`;
    shorts.push(whole(short));
    longs.push(whole(long));
    contracts.push({ symbol: name, effects: ['w a.value', 'w b.value'], invariants: Array(loops).fill(['true']) });
    const inputs = Array.from({ length: 6 }, (_, i): Argument[] => {
      const a: Cell<bigint | number> = { value: pick(values) };
      const b = i % 3 === 0 ? a : { value: pick(values) };
      return [a, b, pick(values), pick(values), next(2) === 0];
    });
    functions.push({ name, inputs });
  }
  const head = `interface Cell { value: ${type} }\n` +
    `export function bump(p: Cell): ${type} { p.value++; return p.value; }\n`;
  const longHead = head.replace('p.value++', `p.value = p.value + ${of(1)}`);
  return { short: head + shorts.join(''), long: longHead + longs.join(''), contracts, functions };
}
