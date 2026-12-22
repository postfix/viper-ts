import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileListDigest, sha256 } from '../../src/hash.ts';

const ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

test('sha256 gives the hex digest of bytes and of UTF-8 text', () => {
  assert.equal(sha256('abc'), ABC);
  assert.equal(sha256(new Uint8Array([97, 98, 99])), ABC);
  assert.equal(sha256('é'), sha256(new Uint8Array([0xc3, 0xa9])));
});

test('fileListDigest hashes one line per file, sorted by the bytes of the path', () => {
  // In UTF-16 order the emoji sorts before U+FFFF, in byte order after it.
  const files = ['\u{1F600}', 'a', '\uFFFF', 'B'].map((path, i) => ({ path, sha256: `h${i}` }));
  assert.equal(fileListDigest(files), sha256('h3 B\nh1 a\nh2 \uFFFF\nh0 \u{1F600}\n'));
  assert.equal(fileListDigest([]), sha256(''));
});
