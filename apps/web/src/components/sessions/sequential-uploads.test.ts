import { describe, expect, it } from 'vitest';
import { runSequentially } from './sequential-uploads';

describe('runSequentially', () => {
  it('starts the next item only after the previous one settles, in order', () => {
    const started: string[] = [];
    const settle = new Map<string, () => void>();
    runSequentially(['week1.pdf', 'week2.pdf', 'week10.pdf'], (item, settled) => {
      started.push(item);
      settle.set(item, settled);
    });
    expect(started).toEqual(['week1.pdf']);
    settle.get('week1.pdf')?.();
    expect(started).toEqual(['week1.pdf', 'week2.pdf']);
    settle.get('week2.pdf')?.();
    expect(started).toEqual(['week1.pdf', 'week2.pdf', 'week10.pdf']);
  });

  it('a settle callback fired twice does not skip ahead', () => {
    const started: number[] = [];
    const settle: Array<() => void> = [];
    runSequentially([1, 2, 3], (item, settled) => {
      started.push(item);
      settle.push(settled);
    });
    settle[0]?.();
    settle[0]?.();
    expect(started).toEqual([1, 2]);
  });

  it('keeps going when an earlier item fails (the caller settles on failure too)', () => {
    const started: number[] = [];
    runSequentially([1, 2], (item, settled) => {
      started.push(item);
      settled();
    });
    expect(started).toEqual([1, 2]);
  });
});
