// Reads functions of a Viper file of this repository and computes them in Node, so that a test checks the lines of
// the file and not a copy of them. It knows the little that semantics/remainder.vpr uses: domain functions with an
// interpretation, calls, `let`, `? :`, `==>`, `||`, `&&`, `!`, `==` and integer literals. Anything else is an error.
// semantics/bits.vpr uses no more. A bit-vector is held as the unsigned integer of its bits.
import { readFileSync } from 'node:fs';

type Value = bigint | number | boolean;
type Env = Record<string, Value>;
type Term = (env: Env) => Value;
export interface Ensures { text: string; premise: (env: Env) => boolean; holds: (env: Env) => boolean }

const view = new DataView(new ArrayBuffer(8));
const toWord = (x: number) => (view.setFloat64(0, x), view.getBigUint64(0));

// What each SMT-LIB function computes. A new interpretation needs a line here.
const INTERPRETATIONS: Record<string, (...args: never[]) => Value> = {
  '(_ int2bv 64)': (i: bigint) => BigInt.asUintN(64, i),
  '(_ to_fp 11 53)': (w: bigint) => (view.setBigUint64(0, w), view.getFloat64(0)),
  'fp.neg': (a: number) => -a,
  'fp.add RNE': (a: number, b: number) => a + b,
  'fp.sub RNE': (a: number, b: number) => a - b,
  'fp.mul RNE': (a: number, b: number) => a * b,
  'fp.div RNE': (a: number, b: number) => a / b,
  'fp.eq': (a: number, b: number) => a === b,
  'fp.lt': (a: number, b: number) => a < b,
  'fp.leq': (a: number, b: number) => a <= b,
  'fp.gt': (a: number, b: number) => a > b,
  'fp.geq': (a: number, b: number) => a >= b,
  'fp.abs': (a: number) => Math.abs(a),
  'fp.roundToIntegral RTZ': (a: number) => Math.trunc(a),
  'fp.isNegative': (a: number) => a < 0 || Object.is(a, -0),
  'fp.isNaN': (a: number) => Number.isNaN(a),
  'fp.isInfinite': (a: number) => a === Infinity || a === -Infinity,
  'fp.to_ieee_bv': (a: number) => toWord(a),
  bvand: (a: bigint, b: bigint) => a & b,
  bvor: (a: bigint, b: bigint) => a | b,
  bvlshr: (a: bigint, b: bigint) => (b > 63n ? 0n : a >> b),
  bvuge: (a: bigint, b: bigint) => a >= b,
  bvurem: (a: bigint, b: bigint) => (b === 0n ? a : a % b),
  '(_ to_fp_unsigned 11 53) RNE': (w: bigint) => Number(w),
  // The signed conversion, which is used on a bit-vector of 32 bits only.
  '(_ to_fp 11 53) RNE': (w: bigint) => Number(BigInt.asIntN(32, w)),
  '(_ int2bv 32)': (i: bigint) => BigInt.asUintN(32, i),
  '(_ extract 31 0)': (w: bigint) => BigInt.asUintN(32, w),
  bvxor: (a: bigint, b: bigint) => a ^ b,
};

// The functions whose result depends on the width of their domain.
const OF_WIDTH: Record<string, (width: number) => (...args: never[]) => Value> = {
  bvneg: (width) => (a: bigint) => BigInt.asUintN(width, -a),
  bvnot: (width) => (a: bigint) => BigInt.asUintN(width, ~a),
  bvsub: (width) => (a: bigint, b: bigint) => BigInt.asUintN(width, a - b),
  bvshl: (width) => (a: bigint, b: bigint) => (b >= BigInt(width) ? 0n : BigInt.asUintN(width, a << b)),
  bvashr: (width) => (a: bigint, b: bigint) => BigInt.asUintN(width, BigInt.asIntN(width, a) >> (b >= BigInt(width) ? BigInt(width - 1) : b)),
};

const TOKEN = /\s*(==>|&&|\|\||==|[!?:(),]|\d+|\w+)/y;

function parser(text: string, call: (name: string, args: Value[]) => Value) {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  for (let end = 0; end < text.trimEnd().length; end = TOKEN.lastIndex) {
    const found = TOKEN.exec(text);
    if (!found) throw new Error(`not read: ${text.slice(end)}`);
    tokens.push(found[1]!);
  }
  let next = 0;
  const take = (token: string) => tokens[next] === token && (next += 1, true);
  const expect = (token: string) => {
    if (!take(token)) throw new Error(`${token} expected before ${tokens[next]} in: ${text}`);
  };
  const expression = (): Term => {
    if (take('let')) {
      const name = tokens[next++]!;
      expect('==');
      const value = expression();
      expect('in');
      const body = expression();
      return (env) => body({ ...env, [name]: value(env) });
    }
    const condition = implication();
    if (!take('?')) return condition;
    const whenTrue = expression();
    expect(':');
    const whenFalse = expression();
    return (env) => (condition(env) ? whenTrue(env) : whenFalse(env));
  };
  const implication = (): Term => {
    const left = disjunction();
    if (!take('==>')) return left;
    const right = implication();
    return (env) => !left(env) || right(env);
  };
  const disjunction = (): Term => {
    let found = conjunction();
    while (take('||')) {
      const [left, right] = [found, conjunction()];
      found = (env) => left(env) || right(env);
    }
    return found;
  };
  const conjunction = (): Term => {
    let found = equality();
    while (take('&&')) {
      const [left, right] = [found, equality()];
      found = (env) => left(env) && right(env);
    }
    return found;
  };
  // `==` of Viper is the identity of the values: it tells 0 from -0.
  const equality = (): Term => {
    const left = unary();
    if (!take('==')) return left;
    const right = unary();
    return (env) => Object.is(left(env), right(env));
  };
  const unary = (): Term => {
    if (take('!')) {
      const operand = unary();
      return (env) => !operand(env);
    }
    if (take('(')) {
      const inside = expression();
      expect(')');
      return inside;
    }
    const token = tokens[next++]!;
    if (/^\d/.test(token)) return () => BigInt(token);
    if (!take('(')) {
      return (env) => {
        if (!(token in env)) throw new Error(`no variable ${token} in: ${text}`);
        return env[token]!;
      };
    }
    const args: Term[] = [];
    while (!take(')')) {
      args.push(expression());
      take(',');
    }
    return (env) => call(token, args.map((arg) => arg(env)));
  };
  return {
    whole(): Term {
      const found = expression();
      if (next !== tokens.length) throw new Error(`not read: ${tokens.slice(next).join(' ')} in: ${text}`);
      return found;
    },
  };
}

// The functions of these texts of semantics/, by name, and each function of the file with its own text.
function load(source: string) {
  const functions = new Map<string, (...args: Value[]) => Value>();
  const call = (called: string, args: Value[]) => {
    const found = functions.get(called);
    if (!found) throw new Error(`no function ${called}`);
    return found(...args);
  };
  for (const [, sort, members] of source.matchAll(/^domain \w+ interpretation \(SMTLIB: "([^"]+)"\) \{\n([^]*?)^\}/gm)) {
    const width = Number(/^\(_ BitVec (\d+)\)$/.exec(sort!)?.[1]);
    for (const [, declared, interpretation] of members!.matchAll(/function (\w+)\([^)]*\): \w+ interpretation "([^"]+)"/g)) {
      const computed = OF_WIDTH[interpretation!] && width ? OF_WIDTH[interpretation!]!(width) : INTERPRETATIONS[interpretation!];
      if (!computed) throw new Error(`no meaning for the interpretation ${interpretation}`);
      functions.set(declared!, computed as (...args: Value[]) => Value);
    }
  }
  const parts = source.split(/^(?=function )/m).filter((one) => one.startsWith('function ')).map((part) => {
    const [, declared, parameters] = /^function (\w+)\(([^)]*)\)/.exec(part)!;
    const names = parameters!.split(',').map((one) => one.split(':')[0]!.trim());
    const body = /^\{\n([^]*?)^\}/m.exec(part);
    if (body) {
      const term = parser(body[1]!, call).whole();
      functions.set(declared!, (...args) => term(Object.fromEntries(names.map((one, i) => [one, args[i]!]))));
    }
    return { declared: declared!, part, body };
  });
  return { call, parts };
}

const textOf = (files: string[]) => files.map((file) => readFileSync(new URL(`../../../semantics/${file}.vpr`, import.meta.url), 'utf8')).join('\n');
const uncommented = (source: string) => source.replace(/^\s*\/\/.*$/gm, '');

/** A call of a function with a body, of the files of semantics/ with these names and of `text` behind them. */
export function functionsOf(files: string[], text = ''): (name: string, args: Value[]) => Value {
  const { call, parts } = load(uncommented(`${textOf(files)}\n${text}`));
  for (const { declared, part, body } of parts) {
    if (body && /^  (requires|ensures) /m.test(part.slice(0, body.index))) throw new Error(`${declared} has a requires or ensures line`);
  }
  return call;
}

/** The `ensures` lines of `name`, read from the files of semantics/ with these names. */
export function ensuresOf(files: string[], name: string): Ensures[] {
  const { call, parts } = load(uncommented(textOf(files)));
  let ensures: Ensures[] | undefined;
  for (const { declared, part, body } of parts) {
    if (/^  requires /m.test(part) && declared === name) throw new Error(`${name} has a requires line`);
    if (declared !== name) continue;
    const head = body ? part.slice(0, body.index) : part;
    ensures = head.split(/^  ensures /m).slice(1).map((line) => {
      const [premise, ...post] = line.split('==>');
      if (post.length !== 1) throw new Error(`an ensures line without one ==>: ${line}`);
      const [when, then] = [parser(premise!, call).whole(), parser(post[0]!, call).whole()];
      return { text: line.trim(), premise: (env) => when(env) === true, holds: (env) => then(env) === true };
    });
  }
  if (!ensures?.length) throw new Error(`no ensures lines of ${name}`);
  return ensures;
}
