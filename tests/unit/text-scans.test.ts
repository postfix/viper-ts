// What reads the text of a project, or what a program said of it, reads it in time that grows with its length
// (code-review-48). The counters say what a scan has read, so a busy computer changes nothing here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commentsIn, commentWork } from '../../src/frontend/math.ts';
import { refusal, REFUSED, refusalWork } from '../../src/terminal.ts';

test('the comments of a text, each once', () => {
  assert.deepEqual(commentsIn('#!x\n// a /* b\r/* c // d */ e /** f */\u2028// g'), ['// a /* b', '/* c // d */', '/** f */', '// g']);
  assert.deepEqual(commentsIn('a / b /'), []);
  // One that is not closed takes the rest, so that what it holds is still read.
  assert.deepEqual(commentsIn('/* a\n// @jsx h'), ['/* a\n// @jsx h']);
});

// What a scan read of `text(n)`, for each character.
function reads(work: { read: number }, scan: (text: string) => unknown, text: (n: number) => string): number[] {
  return [1_000, 8_000].map((n) => {
    const input = text(n);
    const before = work.read;
    scan(input);
    return (work.read - before) / input.length;
  });
}

test('comments that are not closed are read once', () => {
  for (const each of reads(commentWork, commentsIn, (n) => `#!${'/*x'.repeat(n)}`)) assert.ok(each > 0.9 && each <= 1, `${each}`);
});

test('a line with many "spawn " is read once', () => {
  for (const each of reads(refusalWork, refusal, (n) => `${'spawn '.repeat(n)}\n${'spawn x '.repeat(n)}`)) {
    assert.ok(each > 0.9 && each <= 1, `${each}`);
  }
});

test('what says that a start was refused', () => {
  for (const said of ['spawn EAGAIN', 'Error: spawn /usr/bin/z3 ENOMEM', 'SPAWN x eagain.', 'spawn a spawn EAGAIN', 'spawn  EAGAIN']) {
    assert.equal(refusal(said), REFUSED, said);
  }
  for (const said of ['spawn xEAGAIN', 'spawn EAGAINS', 'EAGAIN spawn', 'spawn x\nEAGAIN', 'spawnEAGAIN', 'spawn x:EAGAIN']) {
    assert.equal(refusal(said), undefined, said);
  }
});
