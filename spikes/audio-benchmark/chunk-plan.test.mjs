import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planChunks } from './chunk-plan.mjs';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('120 min at 15 min / 8 s overlap produces 9 chunks with exact overlap', () => {
  const chunks = planChunks({ durationSec: 7200, chunkSec: 900, overlapSec: 8 });
  assert.equal(chunks.length, 9);
  assert.deepEqual(chunks[0], { index: 0, startSec: 0, endSec: 900, durationSec: 900, newAudioSec: 892 });
  assert.deepEqual(chunks[1], { index: 1, startSec: 892, endSec: 1792, durationSec: 900, newAudioSec: 892 });
  // Last chunk is clipped to the source duration.
  const last = chunks.at(-1);
  assert.equal(last.startSec, 7136);
  assert.equal(last.endSec, 7200);
  close(last.durationSec, 64);
  // Every boundary repeats exactly the overlap.
  for (let i = 1; i < chunks.length; i += 1) {
    close(chunks[i].startSec, chunks[i - 1].endSec - 8);
  }
});

test('duration not divisible by step clips only the last chunk', () => {
  const chunks = planChunks({ durationSec: 1000, chunkSec: 900, overlapSec: 8 });
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0].endSec, 900);
  assert.equal(chunks[1].startSec, 892);
  assert.equal(chunks[1].endSec, 1000);
  close(chunks[1].durationSec, 108);
});

test('exact-duration input produces one full chunk and stops', () => {
  const chunks = planChunks({ durationSec: 900, chunkSec: 900, overlapSec: 8 });
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].durationSec, 900);
});

test('input shorter than one chunk produces one clipped chunk', () => {
  const chunks = planChunks({ durationSec: 300, chunkSec: 900, overlapSec: 8 });
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].durationSec, 300);
});

test('zero overlap is allowed and tiles the source exactly', () => {
  const chunks = planChunks({ durationSec: 1800, chunkSec: 900, overlapSec: 0 });
  assert.deepEqual(chunks.map((c) => c.startSec), [0, 900]);
  assert.equal(chunks.at(-1).endSec, 1800);
});

test('invalid configurations are rejected instead of looping', () => {
  assert.throws(() => planChunks({ durationSec: 0, chunkSec: 900, overlapSec: 8 }), RangeError);
  assert.throws(() => planChunks({ durationSec: 100, chunkSec: 0, overlapSec: 0 }), RangeError);
  assert.throws(() => planChunks({ durationSec: 100, chunkSec: 900, overlapSec: -1 }), RangeError);
  assert.throws(() => planChunks({ durationSec: 100, chunkSec: 900, overlapSec: 900 }), RangeError);
});
