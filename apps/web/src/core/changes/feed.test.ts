// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { formatCursor, needsReset, parseCursor } from './feed';

describe('parseCursor', () => {
  it.each(['', '1', 'a.b', '1.-2', '1.2.3', '12345678901.1', '1.1234567890123456', ' 1.2', '1.2 ', '01e3.2'])(
    'rejects %j',
    (raw) => expect(parseCursor(raw)).toBeNull(),
  );
  it('accepts a well-formed cursor and round-trips', () => {
    expect(parseCursor('16384.42')).toEqual({ epoch: 16384, id: 42 });
    expect(formatCursor({ epoch: 16384, id: 42 })).toBe('16384.42');
    expect(parseCursor(formatCursor({ epoch: 7, id: 0 }))).toEqual({ epoch: 7, id: 0 });
  });
});

describe('needsReset', () => {
  const s = { epoch: 10, head: 100, oldest: 50 };
  it('resets without a cursor', () => expect(needsReset(undefined, s)).toBe(true));
  it('resets on a foreign epoch', () => expect(needsReset({ epoch: 11, id: 60 }, s)).toBe(true));
  it('resets when the cursor is ahead of the head', () =>
    expect(needsReset({ epoch: 10, id: 101 }, s)).toBe(true));
  it('resets when pruned past the cursor', () => expect(needsReset({ epoch: 10, id: 48 }, s)).toBe(true));
  it('does not reset at oldest - 1 (still contiguous)', () =>
    expect(needsReset({ epoch: 10, id: 49 }, s)).toBe(false));
  it('does not reset at the head', () => expect(needsReset({ epoch: 10, id: 100 }, s)).toBe(false));
  it('handles an empty table (head 0, no oldest)', () => {
    const empty = { epoch: 10, head: 0, oldest: null };
    expect(needsReset({ epoch: 10, id: 0 }, empty)).toBe(false);
    expect(needsReset({ epoch: 10, id: 1 }, empty)).toBe(true);
  });
});
