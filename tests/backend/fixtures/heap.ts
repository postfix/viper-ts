// Every true case of the corpus with a record parameter, and the false cases that the backend tests name:
// copies of the tables under "Corpus" in the M3 design. A test compares them with the corpus cases.
export interface HeapCase {
  id: string;
  source: string;
  /** `w a.value` or `r b.value`. */
  effects: string[];
  requires?: string[];
  ensures: string[];
}

const CELL = 'interface Cell { value: bigint }\n';
const NUMBER_CELL = 'interface Cell { value: number }\n';
const TWO_TYPES = 'interface Left { id: bigint; value: bigint }\ninterface Right { tag: bigint; value: bigint }\n';
const TAGGED = 'interface Metres { unit: "m"; value: bigint }\ninterface Feet { unit: "ft"; value: bigint }\n';
const ACCOUNT = 'interface Account { balance: bigint; open: boolean; owner: string }\n';

const fn = (types: string, parameters: string, body: string, result = 'bigint') =>
  `${types}export function f(${parameters}): ${result} { ${body} }\n`;

const AB = 'a: Cell, b: Cell';
const UPDATE = fn(CELL, AB, 'a.value = a.value + 1n; return b.value;');
const LOCAL_ALIAS = fn(CELL, 'a: Cell', 'const c = a; c.value = c.value + 1n; return a.value;');

export const TRUE_CASES: HeapCase[] = [
  { id: 'true-heap-update', source: UPDATE, effects: ['w a.value', 'r b.value'],
    ensures: ['a === b ? result === old(b.value) + 1n : result === old(b.value)'] },
  { id: 'true-heap-swap', source: fn(CELL, AB, 'const t = a.value; a.value = b.value; b.value = t; return 0n;'),
    effects: ['w a.value', 'w b.value'], ensures: ['a.value === old(b.value)', 'b.value === old(a.value)'] },
  { id: 'true-heap-same-object', source: fn(CELL, AB, 'a.value = 5n; return b.value;'),
    effects: ['w a.value', 'r b.value'], requires: ['a === b'], ensures: ['result === 5n'] },
  { id: 'true-heap-local-alias', source: LOCAL_ALIAS, effects: ['w a.value'], ensures: ['result === old(a.value) + 1n'] },
  { id: 'true-heap-branch-write',
    source: fn(CELL, `${AB}, p: boolean`, 'if (p) { a.value = 1n; } else { b.value = 2n; } return a.value;'),
    effects: ['w a.value', 'w b.value'],
    ensures: ['!p || result === 1n', 'p || a === b || result === old(a.value)', 'p || a !== b || result === 2n'] },
  { id: 'true-heap-allocate',
    source: fn(CELL, 'a: Cell', 'const c = { value: a.value }; c.value = c.value + 1n; return c.value;'),
    effects: ['r a.value'], ensures: ['result === old(a.value) + 1n', 'a.value === old(a.value)'] },
  { id: 'true-heap-fresh-identity',
    source: fn(CELL, 'a: Cell', 'const c: Cell = { value: 1n }; const d: Cell = { value: 1n }; return c !== d && c !== a;', 'boolean'),
    effects: [], ensures: ['result'] },
  { id: 'true-heap-boolean-write', source: fn('interface Flag { on: boolean }\n', 'a: Flag', 'a.on = !a.on; return a.on;', 'boolean'),
    effects: ['w a.on'], ensures: ['result !== old(a.on)', 'a.on === result'] },
  { id: 'true-heap-two-fields',
    source: fn(ACCOUNT, 'a: Account, n: bigint', 'if (a.open && n > 0n) { a.balance = a.balance + n; } return a.balance;'),
    effects: ['w a.balance', 'r a.open'],
    ensures: ['a.open === old(a.open)', '!(old(a.open) && n > 0n) || result === old(a.balance) + n',
      'old(a.open) && n > 0n || result === old(a.balance)'] },
  { id: 'true-heap-number-frame', source: fn(NUMBER_CELL, AB, 'a.value = b.value; return 0n;'),
    effects: ['w a.value', 'r b.value'], ensures: ['old(b.value) === old(b.value) || a.value !== a.value'] },
  { id: 'true-heap-two-types', source: fn(TWO_TYPES, 'a: Left, b: Right', 'a.value = 2n; b.value = 3n; return a.value;'),
    effects: ['w a.value', 'w b.value'], ensures: ['a === b ? result === 3n : result === 2n'] },
  { id: 'true-heap-reassigned-parameter', source: fn(CELL, AB, 'a = b; a.value = 7n; return b.value;'),
    effects: ['r a.value', 'w b.value'], ensures: ['result === 7n', 'a === b || a.value === old(a.value)'] },
  { id: 'true-heap-guarded-read', source: fn(CELL, AB, 'if (a === b && a.value > 0n) { return 1n; } return 0n;'),
    effects: ['r b.value'], ensures: ['result === (a === b && b.value > 0n ? 1n : 0n)'] },
  { id: 'true-heap-conditional',
    source: fn(CELL, `${AB}, p: boolean`, 'const c = p ? a : b; c.value = 9n; return p ? a.value : b.value;'),
    effects: ['w a.value', 'w b.value'], ensures: ['result === 9n'] },
  { id: 'true-heap-early-return',
    source: fn(CELL, 'a: Cell', 'if (a.value < 0n) { a.value = 0n; return 0n; } return a.value;'),
    effects: ['w a.value'], ensures: ['result >= 0n', 'a.value === result'] },
  { id: 'true-heap-three', source: fn(CELL, `${AB}, c: Cell`, 'a.value = 1n; return b.value + c.value;'),
    effects: ['w a.value', 'r b.value', 'r c.value'],
    ensures: ['result === (a === b ? 1n : old(b.value)) + (a === c ? 1n : old(c.value))'] },
  { id: 'true-heap-maybe-fresh',
    source: fn(CELL, 'a: Cell, p: boolean', 'let c = a; if (p) { c = { value: 1n }; } c.value = 5n; return c.value;'),
    effects: ['w a.value'], ensures: ['result === 5n', 'a.value === (p ? old(a.value) : 5n)'] },
  { id: 'true-heap-tagged-types', source: fn(TAGGED, 'a: Metres, b: Feet', 'a.value = 1n; return b.value;'),
    effects: ['w a.value', 'r b.value'], requires: ['a !== b'], ensures: ['result === old(b.value)'] },
  { id: 'true-update-alias', source: fn(CELL, AB, 'a.value++; b.value += 2n; return a.value;'),
    effects: ['w a.value', 'w b.value'],
    ensures: ['a === b ? result === old(a.value) + 3n : result === old(a.value) + 1n',
      'a === b || b.value === old(b.value) + 2n'] },
];

const falseCase = (id: string, source: string, effects: string[], ensures: string[], requires: string[] = []): HeapCase =>
  ({ id, source, effects, requires, ensures });

export const FALSE_CASES = {
  update: falseCase('false-heap-update', UPDATE, ['w a.value', 'r b.value'], ['result === old(b.value)']),
  old: falseCase('false-heap-old', LOCAL_ALIAS, ['w a.value'], ['result === old(a.value)']),
  writeRestored: falseCase('false-heap-write-restored',
    fn(CELL, 'a: Cell', 'const t = a.value; a.value = t + 1n; a.value = t; return 0n;'),
    ['r a.value'], ['a.value === old(a.value)']),
  writeReader: falseCase('false-heap-write-reader', fn(CELL, 'a: Cell', 'a.value = a.value; return 0n;'),
    ['r a.value'], ['result === 0n']),
  allocateSame: falseCase('false-heap-allocate-same',
    fn(CELL, 'a: Cell', 'const c = { value: a.value }; return c === a;', 'boolean'), ['r a.value'], ['result']),
};
