// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { EMBED_BATCH, EMBED_BATCH_CHARS, embedBatches } from './index';

describe('embedBatches', () => {
  it('splits by item count, keeping order', () => {
    const texts = Array.from({ length: 2 * EMBED_BATCH + 1 }, (_, i) => `t${i}`);
    const got = embedBatches(texts);
    expect(got.map((b) => b.length)).toEqual([EMBED_BATCH, EMBED_BATCH, 1]);
    expect(got.flat()).toEqual(texts);
  });

  it('splits by characters before the request gets too large', () => {
    const long = 'x'.repeat(8000);
    const perBatch = Math.floor(EMBED_BATCH_CHARS / long.length);
    expect(embedBatches(Array.from({ length: perBatch + 1 }, () => long)).map((b) => b.length)).toEqual([
      perBatch,
      1,
    ]);
  });

  it('leaves token headroom for dense text, even at 1.5 tokens a character', () => {
    const got = embedBatches(Array.from({ length: EMBED_BATCH }, () => 'x'.repeat(2800)));
    const largest = Math.max(...got.map((b) => b.join('').length));
    expect(largest * 1.5).toBeLessThanOrEqual(300_000);
  });

  it('returns no request for no text', () => {
    expect(embedBatches([])).toEqual([]);
  });
});
