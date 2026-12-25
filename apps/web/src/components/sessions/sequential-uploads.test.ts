import { describe, expect, it } from 'vitest';
import { createSequentialQueue } from './sequential-uploads';

describe('a single batch', () => {
  it('starts the next item only after the previous one settles, in order', () => {
    const started: string[] = [];
    const settle = new Map<string, () => void>();
    createSequentialQueue<string>()(['week1.pdf', 'week2.pdf', 'week10.pdf'], (item, settled) => {
      started.push(item);
      settle.set(item, settled);
    });
    expect(started).toEqual(['week1.pdf']);
    settle.get('week1.pdf')?.();
    expect(started).toEqual(['week1.pdf', 'week2.pdf']);
    settle.get('week2.pdf')?.();
    expect(started).toEqual(['week1.pdf', 'week2.pdf', 'week10.pdf']);
  });

  it('a start that throws synchronously counts as settled and the queue moves on', () => {
    const started: number[] = [];
    createSequentialQueue<number>()([1, 2, 3], (item, settled) => {
      started.push(item);
      if (item === 1) throw new Error('boom');
      settled();
    });
    expect(started).toEqual([1, 2, 3]);
  });

  it('a settle callback fired twice does not skip ahead', () => {
    const started: number[] = [];
    const settle: Array<() => void> = [];
    createSequentialQueue<number>()([1, 2, 3], (item, settled) => {
      started.push(item);
      settle.push(settled);
    });
    settle[0]?.();
    settle[0]?.();
    expect(started).toEqual([1, 2]);
  });

  it('keeps going when an earlier item fails (the caller settles on failure too)', () => {
    const started: number[] = [];
    createSequentialQueue<number>()([1, 2], (item, settled) => {
      started.push(item);
      settled();
    });
    expect(started).toEqual([1, 2]);
  });
});

describe('createSequentialQueue', () => {
  it('appends a later batch after the running one instead of starting a second chain', () => {
    const started: string[] = [];
    const settle = new Map<string, () => void>();
    const push = createSequentialQueue<string>();
    const start = (item: string, settled: () => void) => {
      started.push(item);
      settle.set(item, settled);
    };
    push(['a1', 'a2'], start);
    push(['b1'], start);
    expect(started).toEqual(['a1']);
    settle.get('a1')?.();
    expect(started).toEqual(['a1', 'a2']);
    settle.get('a2')?.();
    expect(started).toEqual(['a1', 'a2', 'b1']);
  });

  it('starts a new batch immediately once the queue has drained', () => {
    const started: string[] = [];
    const push = createSequentialQueue<string>();
    const start = (item: string, settled: () => void) => {
      started.push(item);
      settled();
    };
    push(['a'], start);
    push(['b'], start);
    expect(started).toEqual(['a', 'b']);
  });
});
