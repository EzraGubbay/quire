// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { backfillContentHashes, FIND_DUPLICATE_BACKFILL_ROWS, findDuplicate, sourceRel } from './dedupe';

const readStoredFile = vi.hoisted(() => vi.fn(async (_rel: string) => new Uint8Array([1])));
vi.mock('@/lib/files', async (orig) => ({
  ...(await orig<typeof import('@/lib/files')>()),
  readStoredFile,
}));

type Row = { id: string; originalPath: string | null; filePath: string | null };

/** A fake executor: each select resolves the next queued page; updates are recorded. */
function fakeDb(pages: Row[][]) {
  const updates: Record<string, unknown>[] = [];
  const chain = (root: string, set?: Record<string, unknown>): unknown =>
    new Proxy(() => {}, {
      get: (_t, prop) => {
        if (prop === 'then')
          return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => {
            if (root === 'update' && set) updates.push(set);
            return Promise.resolve(root === 'select' ? (pages.shift() ?? []) : []).then(res, rej);
          };
        return (arg: unknown) => chain(root, prop === 'set' ? (arg as Record<string, unknown>) : set);
      },
    });
  const db = new Proxy({}, { get: (_t, root) => () => chain(String(root)) }) as unknown as Db;
  return { db, updates };
}

const row = (
  id: string,
  filePath: string | null = `p/${id}.pdf`,
  originalPath: string | null = null,
): Row => ({
  id,
  originalPath,
  filePath,
});

describe('sourceRel', () => {
  it('prefers the original upload over the PDF', () => {
    expect(sourceRel({ originalPath: 'o.pptx', filePath: 'f.pdf' })).toBe('o.pptx');
    expect(sourceRel({ originalPath: null, filePath: 'f.pdf' })).toBe('f.pdf');
    expect(sourceRel({ originalPath: null, filePath: null })).toBeNull();
  });
});

describe('backfillContentHashes', () => {
  it('hashes readable rows and skips unreadable ones', async () => {
    const { db, updates } = fakeDb([[row('a'), row('b')]]);
    const readFile = vi.fn(async (rel: string) => {
      if (rel.includes('b')) throw new Error('ENOENT');
      return new Uint8Array([1, 2, 3]);
    });
    const out = await backfillContentHashes(db, { readFile });
    expect(out).toEqual({ hashed: 1, unreadable: 1 });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toHaveProperty('contentHash');
  });

  it('reads the original upload when there is one', async () => {
    const { db } = fakeDb([[row('a', 'p/a.pdf', 'p/a.original.pptx')]]);
    const readFile = vi.fn(async () => new Uint8Array([9]));
    await backfillContentHashes(db, { readFile });
    expect(readFile).toHaveBeenCalledWith('p/a.original.pptx');
  });

  it('walks full batches and calls onBatch after each', async () => {
    const { db, updates } = fakeDb([[row('a'), row('b')], [row('c'), row('d')], [row('e')]]);
    const onBatch = vi.fn(async () => true);
    const out = await backfillContentHashes(db, {
      batch: 2,
      onBatch,
      readFile: async () => new Uint8Array([1]),
    });
    expect(out.hashed).toBe(5);
    expect(updates).toHaveLength(5);
    expect(onBatch).toHaveBeenCalledTimes(2);
  });

  it('stops after maxRows reads, even in the middle of a page', async () => {
    const { db, updates } = fakeDb([[row('a'), row('b'), row('c'), row('d'), row('e')]]);
    const readFile = vi.fn(async () => new Uint8Array([1]));
    const out = await backfillContentHashes(db, { maxRows: 3, readFile });
    expect(out).toEqual({ hashed: 3, unreadable: 0 });
    expect(readFile).toHaveBeenCalledTimes(3);
    expect(updates).toHaveLength(3);
  });

  it('counts unreadable rows toward maxRows', async () => {
    const { db } = fakeDb([[row('a'), row('b'), row('c')]]);
    const readFile = vi.fn(async () => {
      throw new Error('ENOENT');
    });
    const out = await backfillContentHashes(db, { maxRows: 2, readFile });
    expect(out).toEqual({ hashed: 0, unreadable: 2 });
    expect(readFile).toHaveBeenCalledTimes(2);
  });

  it('stops when aborted', async () => {
    const ctl = new AbortController();
    const { db, updates } = fakeDb([[row('a'), row('b')]]);
    const readFile = vi.fn(async () => {
      ctl.abort(new Error('stop'));
      return new Uint8Array([1]);
    });
    await expect(backfillContentHashes(db, { signal: ctl.signal, readFile })).rejects.toThrow('stop');
    expect(updates).toHaveLength(1);
  });
});

describe('findDuplicate', () => {
  it('backfills first, then looks the hash up', async () => {
    const hit = { id: 'doc-1' };
    const { db } = fakeDb([[], [hit as never]] as never);
    expect((await findDuplicate(db, 'proj', 'h'))?.id).toBe('doc-1');
  });
  it('reads at most FIND_DUPLICATE_BACKFILL_ROWS legacy rows and still looks the hash up', async () => {
    readStoredFile.mockClear();
    const full = Array.from({ length: 50 }, (_, i) => row(`r${i}`));
    const hit = { id: 'doc-1' };
    const { db } = fakeDb([full, [hit as never]] as never);
    expect((await findDuplicate(db, 'proj', 'h'))?.id).toBe('doc-1');
    expect(readStoredFile).toHaveBeenCalledTimes(FIND_DUPLICATE_BACKFILL_ROWS);
  });
  it('returns undefined on a miss', async () => {
    const { db } = fakeDb([[], []]);
    expect(await findDuplicate(db, 'proj', 'h')).toBeUndefined();
  });
});
