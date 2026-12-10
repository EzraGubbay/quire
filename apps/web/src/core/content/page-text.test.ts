import { describe, expect, it, vi } from 'vitest';
import { PDF_V2_VERSION } from '@/core/extraction/pdf-v2';
import { PPTX_READER_VERSION } from '@/core/extraction/pptx';
import type { ExtractedPage, Extraction, Extractor } from '@/core/extraction/store';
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
  contentHash: null,
  originalPath: null,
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
    readExtraction: vi.fn<PageTextDeps['readExtraction']>(async () => undefined),
    log: vi.fn<PageTextDeps['log']>(),
    ...over,
  } satisfies PageTextDeps;
  return { deps, page, close, writeCache };
}

const NO_FLAGS = { math: false, picture: false, chart: false, smartArt: false, table: false };
const vp = (pageNo: number, text: string, over: Partial<ExtractedPage> = {}): ExtractedPage => ({
  pageNo,
  text,
  flags: NO_FLAGS,
  ...over,
});
const extraction = (
  extractor: Extractor,
  pages: ExtractedPage[],
  over: Partial<Extraction> = {},
): Extraction => ({
  documentId: 'd1',
  extractor,
  version: extractor === 'pptx-v1' ? PPTX_READER_VERSION : PDF_V2_VERSION,
  sourceHash: null,
  createdAt: new Date(0),
  pages,
  ...over,
});
const threePages = (extractor: Extractor, over: Partial<Extraction> = {}) =>
  extraction(extractor, [vp(1, 'v2 one', { title: 'One' }), vp(2, 'v2 two'), vp(3, 'v2 three')], over);
/** readExtraction answering only for the given (extractor, version) pairs. */
const serving = (...ex: Extraction[]) =>
  vi.fn<PageTextDeps['readExtraction']>(async (_id, extractor, version) =>
    ex.find((e) => e.extractor === extractor && e.version === version),
  );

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

  it('loads every page the budget can show when pages are whitespace-padded', async () => {
    const padded = (n: number) => `${' \n'.repeat(300)}body ${n}${' \n'.repeat(300)}`;
    const { deps } = fakeDeps({
      openPdf: vi.fn(async () => ({
        pageCount: 4,
        page: vi.fn(async (n: number) => ({ text: padded(n), figure: false, math: false })),
        close: vi.fn(),
      })),
    });
    // Raw sums (~1.2k per page) overflow 3000 at page 3, so page 4 would never load; trimmed sums (6 per page) fit.
    const c = await loadPageContent(doc({ pageCount: 4 }), { budget: 3000 }, deps);
    for (const n of [1, 2, 3, 4]) expect(c.texts.get(n)).toBe(padded(n));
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

describe('loadPageContent (v2 mode)', () => {
  const v2 = { budget: 20_000, mode: 'v2' } as const;

  it('legacy mode never reads an extraction', async () => {
    const { deps } = fakeDeps();
    await loadPageContent(doc(), { budget: 20_000, mode: 'legacy' }, deps);
    await loadPageContent(doc(), { budget: 20_000 }, deps);
    expect(deps.readExtraction).not.toHaveBeenCalled();
  });

  it('serves a fresh pptx-v1 extraction without opening the PDF', async () => {
    const { deps } = fakeDeps({ readExtraction: serving(threePages('pptx-v1')) });
    const c = await loadPageContent(doc(), v2, deps);
    expect(c.source).toBe('pptx-v1');
    expect(c.texts.get(1)).toBe('v2 one');
    expect(c.headings.get(1)).toEqual({ title: 'One', figure: false });
    expect(c.headings.get(2)).toEqual({ figure: false });
    expect(deps.openPdf).not.toHaveBeenCalled();
    expect(deps.readCache).not.toHaveBeenCalled();
  });

  it('never asks for an older pptx-v1 version, then serves pdf-v2', async () => {
    const readExtraction = serving(threePages('pdf-v2'));
    const { deps } = fakeDeps({ readExtraction });
    const c = await loadPageContent(doc(), v2, deps);
    expect(c.source).toBe('pdf-v2');
    expect(readExtraction.mock.calls.map((a) => `${a[1]}@${a[2]}`)).toEqual([
      `pptx-v1@${PPTX_READER_VERSION}`,
      `pdf-v2@${PDF_V2_VERSION}`,
    ]);
  });

  it('falls from a stale pptx-v1 to pdf-v2, then to legacy', async () => {
    const stale = threePages('pptx-v1', { sourceHash: 'old' });
    const d = doc({ contentHash: 'new' });
    const withV2 = fakeDeps({ readExtraction: serving(stale, threePages('pdf-v2', { sourceHash: 'new' })) });
    expect((await loadPageContent(d, v2, withV2.deps)).source).toBe('pdf-v2');
    const none = fakeDeps({ readExtraction: serving(stale) });
    const c = await loadPageContent(d, v2, none.deps);
    expect(c.source).toBe('legacy');
    expect(c.texts.get(1)).toBe('fresh 1');
    expect(c.headings.size).toBe(0);
  });

  it('treats a null document hash or a null row hash as fresh', async () => {
    const a = fakeDeps({ readExtraction: serving(threePages('pptx-v1', { sourceHash: 'x' })) });
    expect((await loadPageContent(doc({ contentHash: null }), v2, a.deps)).source).toBe('pptx-v1');
    const b = fakeDeps({ readExtraction: serving(threePages('pptx-v1', { sourceHash: null })) });
    expect((await loadPageContent(doc({ contentHash: 'y' }), v2, b.deps)).source).toBe('pptx-v1');
  });

  it('compares pdf-v2 with the PDF hash only: a deck with an original is always comparable-null', async () => {
    const ex = threePages('pdf-v2', { sourceHash: 'pdf-hash' });
    const deck = fakeDeps({ readExtraction: serving(ex) });
    const c = await loadPageContent(
      doc({ contentHash: 'orig-hash', originalPath: 'p1/d1.odp' }),
      v2,
      deck.deps,
    );
    expect(c.source).toBe('pdf-v2');
    const pdfOnly = fakeDeps({ readExtraction: serving(ex) });
    const d = await loadPageContent(doc({ contentHash: 'other' }), v2, pdfOnly.deps);
    expect(d.source).toBe('legacy');
  });

  it('falls back to legacy on a page-count mismatch or an unknown page count', async () => {
    const ex = threePages('pptx-v1');
    for (const pageCount of [4, null]) {
      const { deps } = fakeDeps({ readExtraction: serving(ex) });
      const c = await loadPageContent(doc({ pageCount }), v2, deps);
      expect(c.source).toBe('legacy');
    }
  });

  it('falls back to legacy and logs once when the read throws', async () => {
    const boom = vi.fn<PageTextDeps['readExtraction']>(async () => {
      throw new TypeError('db down');
    });
    const { deps } = fakeDeps({ readExtraction: boom });
    const c = await loadPageContent(doc(), v2, deps);
    expect(c.source).toBe('legacy');
    expect(deps.log).toHaveBeenCalledTimes(1);
    expect(deps.log).toHaveBeenCalledWith('[content] extraction unreadable (TypeError)');
  });

  it('fills a page with no row or a blank row from legacy, only for those pages', async () => {
    const ex = extraction('pptx-v1', [vp(1, 'v2 one', { title: 'One' }), vp(2, '   '), vp(3, 'v2 three')]);
    const { deps, page } = fakeDeps({ readExtraction: serving(ex) });
    const c = await loadPageContent(doc(), v2, deps);
    expect(c.source).toBe('pptx-v1');
    expect(c.texts.get(1)).toBe('v2 one');
    expect(c.texts.get(2)).toBe('fresh 2');
    expect(c.texts.get(3)).toBe('v2 three');
    expect(page.mock.calls.map((a) => a[0])).toEqual([2]);
    expect(c.headings.has(2)).toBe(false);
    // The legacy page keeps its legacy flags.
    expect([...c.figures]).toEqual([2]);
  });

  it('keeps a blank row that has a picture: empty text, figure heading', async () => {
    const ex = extraction('pptx-v1', [
      vp(1, 'v2 one'),
      vp(2, '', { flags: { ...NO_FLAGS, picture: true } }),
      vp(3, 'v2 three'),
    ]);
    const { deps } = fakeDeps({ readExtraction: serving(ex) });
    const c = await loadPageContent(doc(), v2, deps);
    expect(c.texts.get(2)).toBe('');
    expect(c.headings.get(2)).toEqual({ figure: true });
    expect(deps.openPdf).not.toHaveBeenCalled();
  });

  it('takes figure from picture or chart, not smartArt, and math from the math flag', async () => {
    const ex = extraction('pptx-v1', [
      vp(1, 'a', { flags: { ...NO_FLAGS, chart: true } }),
      vp(2, 'b', { flags: { ...NO_FLAGS, smartArt: true } }),
      vp(3, 'c', { flags: { ...NO_FLAGS, math: true, picture: true } }),
    ]);
    const { deps } = fakeDeps({ readExtraction: serving(ex) });
    const c = await loadPageContent(doc(), v2, deps);
    expect([...c.figures]).toEqual([1, 3]);
    expect([...c.math]).toEqual([3]);
  });

  it('honours the page selection and the budget', async () => {
    const { deps } = fakeDeps({ readExtraction: serving(threePages('pdf-v2')) });
    const only = await loadPageContent(doc(), { ...v2, pages: '2-3' }, deps);
    expect(only.wanted).toEqual([2, 3]);
    expect(only.texts.has(1)).toBe(false);
    const cut = await loadPageContent(doc(), { budget: 3, mode: 'v2' }, deps);
    expect(cut.texts.has(1)).toBe(true);
    expect(cut.texts.has(3)).toBe(false);
  });

  it('loads every page the budget can show when v2 pages are whitespace-padded', async () => {
    const pad = (t: string) => `${' \n'.repeat(300)}${t}${' \n'.repeat(300)}`;
    const ex = extraction('pdf-v2', [
      vp(1, pad('one')),
      vp(2, pad('two')),
      vp(3, pad('three')),
      vp(4, pad('four')),
    ]);
    const { deps } = fakeDeps({ readExtraction: serving(ex) });
    // Raw sums overflow 3000 at page 3, so page 4 would never load; trimmed sums fit.
    const c = await loadPageContent(doc({ pageCount: 4 }), { budget: 3000, mode: 'v2' }, deps);
    for (const n of [1, 2, 3, 4]) expect(c.texts.get(n)?.trim()).not.toBe('');
    expect(c.texts.get(4)).toBe(pad('four'));
  });

  it('reports a bad page spec exactly as legacy does', async () => {
    const { deps } = fakeDeps({ readExtraction: serving(threePages('pdf-v2')) });
    await expect(loadPageContent(doc(), { ...v2, pages: 'x' }, deps)).rejects.toThrow(
      'Bad page range "x". Use e.g. "3", "2-5", "1-3,7" or "10-".',
    );
  });
});
