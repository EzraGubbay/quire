// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rawPdf, rawPdfPages } from './testing/raw-pdf';

// The blank-render guard: a page that paints but renders flat is never cached and is reported through onBlank.
const tmp = mkdtempSync(path.join(tmpdir(), 'slides-blank-'));
process.env.FILES_DIR = tmp;
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('renderPages blank guard', () => {
  let renderPages: typeof import('./slides').renderPages;
  let renderPageImages: typeof import('./slides').renderPageImages;
  let clearBlankCache: typeof import('./slides').clearBlankCache;
  beforeAll(async () => {
    ({ renderPages, renderPageImages, clearBlankCache } = await import('./slides'));
  });
  beforeEach(() => clearBlankCache());

  async function docFor(id: string, content: string) {
    await mkdir(path.join(tmp, id), { recursive: true });
    await writeFile(path.join(tmp, id, `${id}.pdf`), rawPdf(content));
    return { projectId: id, id, filePath: path.join(id, `${id}.pdf`) };
  }
  const opts = { cacheName: 'blank-test', maxWidth: 1024, maxHeight: 1568, quality: 60, maxBytes: 72_000 };

  it('reports a white-filled page as blank and does not cache it', async () => {
    const doc = await docFor('white-rect', '1 g 0 0 720 405 re f');
    const blanks: number[] = [];
    const first = await renderPages(doc, [1], { ...opts, onBlank: (n) => blanks.push(n) });
    expect(first).toEqual([]);
    expect(blanks).toEqual([1]);
    const dir = await readdir(path.join(tmp, doc.projectId, `${doc.id}.blank-test`));
    expect(dir).not.toContain('1.jpg');
    await renderPages(doc, [1], { ...opts, onBlank: (n) => blanks.push(n) });
    expect(blanks).toEqual([1, 1]);
  });

  it('remembers a blank page: a repeat call does not reopen the PDF until the cache is cleared', async () => {
    const doc = await docFor('negative-cache', '1 g 0 0 720 405 re f');
    const pdfPath = path.join(tmp, doc.filePath);
    const bytes = rawPdf('1 g 0 0 720 405 re f');
    const blanks: number[] = [];
    await renderPages(doc, [1], { ...opts, onBlank: (n) => blanks.push(n) });
    await rm(pdfPath);
    await expect(renderPages(doc, [1], { ...opts, onBlank: (n) => blanks.push(n) })).resolves.toEqual([]);
    expect(blanks).toEqual([1, 1]);
    clearBlankCache();
    await expect(renderPages(doc, [1], opts)).rejects.toThrow();
    await writeFile(pdfPath, bytes);
    await renderPages(doc, [1], { ...opts, onBlank: (n) => blanks.push(n) });
    expect(blanks).toEqual([1, 1, 1]);
  });

  it('renderPageImages: a deck with a blank page hits the fast path on the second call', async () => {
    const id = 'deck-blank-page';
    await mkdir(path.join(tmp, id), { recursive: true });
    const pdfPath = path.join(tmp, id, `${id}.pdf`);
    await writeFile(pdfPath, rawPdfPages(['BT /F1 24 Tf 50 200 Td (hello) Tj ET', '1 g 0 0 720 405 re f']));
    const doc = { projectId: id, id, filePath: path.join(id, `${id}.pdf`), pageCount: 2, fileSize: 1 };
    expect((await renderPageImages(doc)).map((i) => i.pageNo)).toEqual([1]);
    await rm(pdfPath);
    expect((await renderPageImages(doc)).map((i) => i.pageNo)).toEqual([1]);
  });

  it('forgets a blank page after the TTL: the PDF is reopened', async () => {
    const doc = await docFor('blank-ttl', '1 g 0 0 720 405 re f');
    await renderPages(doc, [1], opts);
    await rm(path.join(tmp, doc.filePath));
    const { BLANK_TTL_MS } = await import('./slides');
    const real = Date.now();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(real + BLANK_TTL_MS + 1);
    try {
      await expect(renderPages(doc, [1], opts)).rejects.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it('renderPageImages: the render loop skips a page remembered as blank', async () => {
    const id = 'loop-skips-blank';
    await mkdir(path.join(tmp, id), { recursive: true });
    const text = 'BT /F1 24 Tf 50 200 Td (hello) Tj ET';
    await writeFile(path.join(tmp, id, `${id}.pdf`), rawPdfPages([text, '1 g 0 0 720 405 re f', text]));
    const doc = { projectId: id, id, filePath: path.join(id, `${id}.pdf`), pageCount: 3, fileSize: 1 };
    expect((await renderPageImages(doc)).map((i) => i.pageNo)).toEqual([1, 3]);
    const slides = path.join(tmp, id, `${id}.slides`);
    await rm(path.join(slides, '3.jpg'));
    // 1 cached + 1 blank-covered < 3 pages, so the fast path misses and the loop runs.
    expect((await renderPageImages(doc)).map((i) => i.pageNo)).toEqual([1, 3]);
    expect(await stat(path.join(slides, '2.jpg')).catch(() => null)).toBeNull();
  });

  it('renderPageImages: a stale-stamp wipe clears remembered blank pages', async () => {
    const id = 'wipe-clears-blank';
    await mkdir(path.join(tmp, id), { recursive: true });
    const pdfPath = path.join(tmp, id, `${id}.pdf`);
    const text = 'BT /F1 24 Tf 50 200 Td (hello) Tj ET';
    await writeFile(pdfPath, rawPdfPages([text, '1 g 0 0 720 405 re f']));
    const doc = { projectId: id, id, filePath: path.join(id, `${id}.pdf`), pageCount: 2, fileSize: 1 };
    expect((await renderPageImages(doc)).map((i) => i.pageNo)).toEqual([1]);
    await writeFile(pdfPath, rawPdfPages([text, text]));
    expect((await renderPageImages({ ...doc, fileSize: 2 })).map((i) => i.pageNo)).toEqual([1, 2]);
  });

  it('caches a solid non-white slide instead of reporting it blank', async () => {
    const doc = await docFor('solid-blue', '0 0 1 rg 0 0 720 405 re f');
    const blanks: number[] = [];
    const imgs = await renderPages(doc, [1], { ...opts, onBlank: (n) => blanks.push(n) });
    expect(imgs).toHaveLength(1);
    expect(blanks).toEqual([]);
  });

  it('caches a page that paints nothing (legitimately empty)', async () => {
    const doc = await docFor('empty', '');
    const blanks: number[] = [];
    const imgs = await renderPages(doc, [1], { ...opts, onBlank: (n) => blanks.push(n) });
    expect(imgs).toHaveLength(1);
    expect(blanks).toEqual([]);
  });

  it('keeps a page with only a small page number (not flat)', async () => {
    const doc = await docFor('page-number', 'BT /F1 10 Tf 690 20 Td (3) Tj ET');
    const blanks: number[] = [];
    const imgs = await renderPages(doc, [1], { ...opts, onBlank: (n) => blanks.push(n) });
    expect(imgs).toHaveLength(1);
    expect(blanks).toEqual([]);
  });
});

describe('isFlat', () => {
  let isFlat: typeof import('./slides').isFlat;
  beforeAll(async () => {
    ({ isFlat } = await import('./slides'));
  });
  const px = (...rgb: number[][]) => Uint8ClampedArray.from(rgb.flatMap(([r, g, b]) => [r, g, b, 255]));
  it('is true for one colour', () => {
    expect(isFlat(px([255, 255, 255], [255, 255, 255]))).toBe(true);
    expect(isFlat(px([10, 20, 200], [10, 20, 200]))).toBe(true);
  });
  it('is false when one pixel is 7 levels off in a channel', () => {
    expect(isFlat(px([255, 255, 255], [255, 248, 255]))).toBe(false);
  });
  it('tolerates a difference of 6', () => {
    expect(isFlat(px([255, 255, 255], [255, 249, 255]))).toBe(true);
  });
});

describe('isFlatWhite', () => {
  let isFlatWhite: typeof import('./slides').isFlatWhite;
  beforeAll(async () => {
    ({ isFlatWhite } = await import('./slides'));
  });
  const px = (...rgb: number[][]) => Uint8ClampedArray.from(rgb.flatMap(([r, g, b]) => [r, g, b, 255]));
  it('is true for white and near-white, false for flat colour or real ink', () => {
    expect(isFlatWhite(px([255, 255, 255], [250, 255, 255]))).toBe(true);
    expect(isFlatWhite(px([10, 20, 200], [10, 20, 200]))).toBe(false);
    expect(isFlatWhite(px([255, 255, 255], [255, 200, 255]))).toBe(false);
  });
});

describe('encodeWithin', () => {
  let encodeWithin: typeof import('./slides').encodeWithin;
  beforeAll(async () => {
    ({ encodeWithin } = await import('./slides'));
  });
  // Fake canvas whose JPEG length is 1000 * scale * quality.
  const paintAt = (scales: number[]) => async (scale: number) => {
    scales.push(scale);
    return { encode: async (_f: 'jpeg', q: number) => Buffer.alloc(Math.round(1000 * scale * q)) };
  };
  it('returns at the first try when it fits', async () => {
    const scales: number[] = [];
    const r = await encodeWithin(paintAt(scales), 1, 80, 100_000);
    expect(scales).toEqual([1]);
    expect(r.jpeg.length).toBe(80_000);
  });
  it('steps the scale when quality alone does not fit', async () => {
    const scales: number[] = [];
    const r = await encodeWithin(paintAt(scales), 1, 80, 40_000);
    expect(scales.length).toBeGreaterThan(1);
    expect(r.jpeg.length).toBeLessThanOrEqual(40_000);
  });
  it('returns the last, smallest attempt when nothing fits', async () => {
    const scales: number[] = [];
    const r = await encodeWithin(paintAt(scales), 1, 80, 1);
    expect(scales).toHaveLength(4);
    expect(r.jpeg.length).toBe(Math.round(1000 * 0.8 ** 3 * 60));
  });
  it('paints and encodes once without maxBytes', async () => {
    const scales: number[] = [];
    await encodeWithin(paintAt(scales), 1, 80);
    expect(scales).toEqual([1]);
  });
});
