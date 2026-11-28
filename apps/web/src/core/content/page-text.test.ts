import { describe, expect, it, vi } from 'vitest';
import {
  loadPageContent,
  MAX_ON_THE_FLY_BYTES,
  type PageTextDeps,
  type PageTextDoc,
  TEXT_CACHE_VERSION,
  textCachePath,
} from './page-text';

const doc = (over: Partial<PageTextDoc> = {}): PageTextDoc => ({
  id: 'd1',
  projectId: 'p1',
  filePath: 'p1/d1.pdf',
  fileSize: 100,
  pageCount: 3,
  ...over,
});

function fakeDeps(over: Partial<PageTextDeps> = {}) {
  const close = vi.fn();
  const page = vi.fn(async (n: number) => ({ text: `fresh ${n}`, figure: n === 2, math: n === 3 }));
  const writeCache = vi.fn<PageTextDeps['writeCache']>(async () => undefined);
  const deps = {
    storedPages: vi.fn(async () => [
      { pageNo: 1, text: 'stored 1' },
      { pageNo: 2, text: 'stored 2' },
      { pageNo: 3, text: 'stored 3' },
    ]),
    readFile: vi.fn(async () => new Uint8Array([1])),
    openPdf: vi.fn(async () => ({ pageCount: 3, page, close })),
    readCache: vi.fn(async () => null as string | null),
    writeCache,
    ...over,
  } satisfies PageTextDeps;
  return { deps, page, close, writeCache };
}

describe('loadPageContent (legacy)', () => {
  it('analyses the wanted pages, flags them and writes the cache', async () => {
    const { deps, close, writeCache } = fakeDeps();
    const c = await loadPageContent(doc(), { budget: 20_000 }, deps);
    expect(c.wanted).toEqual([1, 2, 3]);
    expect(c.texts.get(2)).toBe('fresh 2');
    expect([...c.figures]).toEqual([2]);
    expect([...c.math]).toEqual([3]);
    expect(close).toHaveBeenCalled();
    expect(writeCache).toHaveBeenCalledTimes(1);
    const [rel, json] = writeCache.mock.calls[0] as [string, string];
    expect(rel).toBe(textCachePath(doc()));
    expect(JSON.parse(json).pages['2']).toEqual({ t: 'fresh 2', f: 1 });
  });

  it('answers from the cache without opening the PDF', async () => {
    const cache = JSON.stringify({
      v: TEXT_CACHE_VERSION,
      pages: { 1: { t: 'c1' }, 2: { t: 'c2', f: 1 }, 3: { t: 'c3' } },
    });
    const { deps, writeCache } = fakeDeps({ readCache: vi.fn(async () => cache) });
    const c = await loadPageContent(doc(), { budget: 20_000 }, deps);
    expect(c.texts.get(2)).toBe('c2');
    expect(deps.openPdf).not.toHaveBeenCalled();
    expect(writeCache).not.toHaveBeenCalled();
  });

  it('ignores a cache of another version or garbage', async () => {
    for (const raw of [
      JSON.stringify({ v: TEXT_CACHE_VERSION - 1, pages: { 1: { t: 'old' } } }),
      'not json',
    ]) {
      const { deps } = fakeDeps({ readCache: vi.fn(async () => raw) });
      const c = await loadPageContent(doc(), { pages: '1', budget: 20_000 }, deps);
      expect(c.texts.get(1)).toBe('fresh 1');
    }
  });

  it('stops analysing once the budget is used', async () => {
    const { deps, page } = fakeDeps();
    const c = await loadPageContent(doc(), { budget: 3 }, deps);
    expect(page).toHaveBeenCalledTimes(1);
    expect(c.texts.get(2)).toBe('stored 2');
  });

  it('falls back to the stored rows when the PDF cannot be opened, and throws with none', async () => {
    const boom = vi.fn(async () => {
      throw new Error('bad pdf');
    });
    const { deps } = fakeDeps({ openPdf: boom });
    const c = await loadPageContent(doc(), { budget: 20_000 }, deps);
    expect(c.texts.get(1)).toBe('stored 1');
    const none = fakeDeps({ openPdf: boom, storedPages: vi.fn(async () => []) });
    await expect(loadPageContent(doc(), { budget: 20_000 }, none.deps)).rejects.toThrow('bad pdf');
  });

  it('serves stored rows for a PDF with no file, and throws for a large one with none', async () => {
    const { deps } = fakeDeps();
    const c = await loadPageContent(doc({ filePath: null }), { budget: 20_000 }, deps);
    expect(c.texts.get(3)).toBe('stored 3');
    expect(deps.openPdf).not.toHaveBeenCalled();
    const big = fakeDeps({ storedPages: vi.fn(async () => []) });
    await expect(
      loadPageContent(doc({ fileSize: MAX_ON_THE_FLY_BYTES + 1 }), { budget: 20_000 }, big.deps),
    ).rejects.toThrow('No stored text for this large PDF');
  });
});
