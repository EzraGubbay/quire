import { describe, expect, it } from 'vitest';
import { sameSource } from './commit';

const read = { filePath: 'p/d.pdf', originalPath: 'p/d.original.pptx', pageCount: 2 };

describe('sameSource', () => {
  it('holds for equal facts, nulls included', () => {
    expect(sameSource(read, { ...read })).toBe(true);
    const none = { filePath: null, originalPath: null, pageCount: null };
    expect(sameSource(none, { ...none })).toBe(true);
  });

  it.each([
    ['filePath', { filePath: 'p/other.pdf' }],
    ['filePath to null', { filePath: null }],
    ['originalPath', { originalPath: 'p/d.original.key' }],
    ['originalPath to null', { originalPath: null }],
    ['pageCount', { pageCount: 3 }],
    ['pageCount to null', { pageCount: null }],
  ])('does not hold when %s differs', (_name, over) => {
    expect(sameSource(read, { ...read, ...over })).toBe(false);
    expect(sameSource({ ...read, ...over }, read)).toBe(false);
  });
});
