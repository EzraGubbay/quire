// Renders a PDF's pages to JPEG files for vision input, with pdf.js (legacy build) and @napi-rs/canvas.
// pdf.js is opened through openPdf (bundled fonts, CMaps, wasm) and the canvas through loadPdfCanvas (one copy).
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openPdf } from '@/core/pdf/open';
import type { Document } from '@/db/schema';
import { filePath } from './files';
import { pageHasPaint } from './pdf';
import { loadPdfCanvas } from './pdf-canvas';

export interface SlideImage {
  pageNo: number;
  /** Relative to FILES_DIR. */
  path: string;
}

/** Token cost of one image at detail "high" after scaling to ~1280 px wide (6 tiles × 170 + 85). */
export const IMAGE_TOKENS_HIGH = 1105;

/** Bump to drop every cached `.slides` render (e.g. after a rendering fix); decks re-render lazily on next use. */
export const SLIDES_CACHE_VERSION = 2;
/** Cache-name prefix of the MCP page-image cache (`<doc>.<prefix>-<fileSize>`); one source for it and the GC. */
export const MCP_IMAGE_CACHE = 'mcp3';

/** Identifies what a `.slides` dir was rendered from: the render version and the PDF's size (replaced PDF => stale). */
export const slidesStamp = (doc: Pick<Document, 'fileSize'>) =>
  `${SLIDES_CACHE_VERSION}:${doc.fileSize ?? 0}`;
const STAMP_FILE = '.stamp';

/** How long a page that rendered blank is remembered, so repeat calls skip its 1-3 s re-render. */
export const BLANK_TTL_MS = 10 * 60_000;
const BLANK_MAX = 1000;
// Negative cache, per process, keyed `<cache dir>#<page>`. Insertion order doubles as age: the oldest goes first.
const blankUntil = new Map<string, number>();
const blankKey = (dir: string, pageNo: number) => `${dir}#${pageNo}`;
const isBlankCached = (dir: string, pageNo: number): boolean => {
  const key = blankKey(dir, pageNo);
  const until = blankUntil.get(key);
  if (until === undefined) return false;
  if (until <= Date.now()) {
    blankUntil.delete(key);
    return false;
  }
  return true;
};
const markBlank = (dir: string, pageNo: number) => {
  const key = blankKey(dir, pageNo);
  blankUntil.delete(key);
  blankUntil.set(key, Date.now() + BLANK_TTL_MS);
  while (blankUntil.size > BLANK_MAX) blankUntil.delete(blankUntil.keys().next().value as string);
};
/** Forget every negative-cache entry (tests). */
export const clearBlankCache = () => blankUntil.clear();

/** Where a document's slide images live: <project>/<doc>.slides/<n>.jpg. */
const slidesDir = (doc: Pick<Document, 'projectId' | 'id'>) => path.join(doc.projectId, `${doc.id}.slides`);

/**
 * Pages of a PDF as JPEGs (cached on disk; rendered once). Returns [] when the document has no file. Width is
 * capped so a slide costs about one high-detail image's worth of tokens.
 */
export async function renderPageImages(
  doc: Pick<Document, 'projectId' | 'id' | 'filePath' | 'pageCount' | 'fileSize'>,
  opts: { maxWidth?: number; quality?: number; maxPages?: number } = {},
): Promise<SlideImage[]> {
  if (!doc.filePath) return [];
  const maxWidth = opts.maxWidth ?? 1280;
  const dir = slidesDir(doc);
  const abs = filePath(dir);
  const want = Math.min(doc.pageCount ?? Number.MAX_SAFE_INTEGER, opts.maxPages ?? 200);
  const stamp = slidesStamp(doc);
  const stamped = (await readFile(path.join(abs, STAMP_FILE), 'utf8').catch(() => null)) === stamp;
  const existing = stamped ? await readdir(abs).catch(() => [] as string[]) : [];
  const have = existing.filter((f) => /^\d+\.jpg$/.test(f)).length;
  // A page that rendered blank recently counts as covered, so a deck with one blank page still hits the fast path.
  const target = Math.min(want, doc.pageCount ?? want);
  let blankCovered = 0;
  if (stamped && Number.isFinite(target) && target < 10_000) {
    for (let i = 1; i <= target; i++) {
      if (!existing.includes(`${i}.jpg`) && isBlankCached(dir, i)) blankCovered++;
    }
  }
  if (have + blankCovered >= target && have > 0) {
    return existing
      .filter((f) => /^\d+\.jpg$/.test(f))
      .map((f) => Number(f.replace('.jpg', '')))
      .sort((a, b) => a - b)
      .slice(0, want)
      .map((n) => ({ pageNo: n, path: path.join(dir, `${n}.jpg`) }));
  }
  // A missing or different stamp means the dir predates a render fix or belongs to a replaced PDF: wipe it, then
  // write the stamp before rendering so an interrupted render resumes page by page. Opening the PDF takes time, so
  // the stamp is re-read afterwards: a concurrent call that already wiped, stamped and rendered meanwhile must not
  // be wiped again. Two calls can still interleave between that re-read and the wipe; worst case a page is missing
  // for one call. Open the PDF first: if it is missing or unreadable, the old images stay instead of being wiped.
  const canvas = await loadPdfCanvas();
  const data = await readFile(filePath(doc.filePath));
  const pdf = await openPdf(data, { canvasFactory: canvas.CanvasFactory });
  try {
    if (!stamped && (await readFile(path.join(abs, STAMP_FILE), 'utf8').catch(() => null)) !== stamp) {
      await rm(abs, { recursive: true, force: true });
      await mkdir(abs, { recursive: true });
      await writeFile(path.join(abs, STAMP_FILE), stamp);
      for (const key of [...blankUntil.keys()]) if (key.startsWith(`${dir}#`)) blankUntil.delete(key);
    }
    const out: SlideImage[] = [];
    const n = Math.min(pdf.numPages, want);
    for (let i = 1; i <= n; i++) {
      const rel = path.join(dir, `${i}.jpg`);
      const target = filePath(rel);
      if (await stat(target).catch(() => null)) {
        out.push({ pageNo: i, path: rel });
        continue;
      }
      if (isBlankCached(dir, i)) continue;
      if (
        (await renderPageTo(pdf, canvas.createCanvas, i, target, maxWidth, opts.quality ?? 80)) === 'blank'
      ) {
        markBlank(dir, i);
        continue;
      }
      out.push({ pageNo: i, path: rel });
    }
    return out;
  } finally {
    await pdf.destroy();
  }
}

type PdfDoc = Awaited<ReturnType<typeof import('pdfjs-dist/legacy/build/pdf.mjs').getDocument>['promise']>;
type CreateCanvas = typeof import('@napi-rs/canvas').createCanvas;

/**
 * Whether RGBA pixels are one flat colour: per channel (R, G, B), max minus min is within `tolerance`. A
 * render that failed to paint comes out exactly flat; a real slide with only a page number does not.
 */
export function isFlat(data: Uint8ClampedArray | Uint8Array, tolerance = 6): boolean {
  let loR = 255;
  let hiR = 0;
  let loG = 255;
  let hiG = 0;
  let loB = 255;
  let hiB = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] as number;
    const g = data[i + 1] as number;
    const b = data[i + 2] as number;
    if (r < loR) loR = r;
    if (r > hiR) hiR = r;
    if (g < loG) loG = g;
    if (g > hiG) hiG = g;
    if (b < loB) loB = b;
    if (b > hiB) hiB = b;
    if (hiR - loR > tolerance || hiG - loG > tolerance || hiB - loB > tolerance) return false;
  }
  return true;
}

/**
 * Whether RGBA pixels are flat white: every channel within `tolerance` of 255 (which also makes them flat). The
 * render canvas is pre-filled white, so a page that failed to paint comes out exactly this; a page that is
 * legitimately one solid colour (a coloured title slide) does not.
 */
export function isFlatWhite(data: Uint8ClampedArray | Uint8Array, tolerance = 6): boolean {
  const floor = 255 - tolerance;
  for (let i = 0; i < data.length; i += 4) {
    if ((data[i] as number) < floor || (data[i + 1] as number) < floor || (data[i + 2] as number) < floor)
      return false;
  }
  return true;
}

type Canvas = import('@napi-rs/canvas').Canvas;
const flatWhiteCanvas = (c: Canvas): boolean =>
  isFlatWhite(c.getContext('2d').getImageData(0, 0, c.width, c.height).data);

/**
 * JPEG-encode a page painted by `paintAt(scale)`, stepping down until it fits `maxBytes`: at each scale the
 * qualities q, q-10, q-20, then the scale shrinks by 0.8, up to 4 scales. Without maxBytes it paints and encodes
 * once. When nothing fits, the last (smallest) attempt is returned. Used by the first render and the blank retry.
 */
export async function encodeWithin<C extends { encode(format: 'jpeg', quality: number): Promise<Buffer> }>(
  paintAt: (scale: number) => Promise<C>,
  startScale: number,
  quality: number,
  maxBytes?: number,
): Promise<{ jpeg: Buffer; canvas: C }> {
  let scale = startScale;
  let result: { jpeg: Buffer; canvas: C } | undefined;
  for (let attempt = 0; attempt < (maxBytes ? 4 : 1); attempt++, scale *= 0.8) {
    const canvas = await paintAt(scale);
    for (const q of maxBytes ? [quality, quality - 10, quality - 20] : [quality]) {
      result = { jpeg: await canvas.encode('jpeg', Math.max(20, q)), canvas };
      if (!maxBytes || result.jpeg.length <= maxBytes) return result;
    }
  }
  if (!result) throw new Error('encodeWithin: nothing rendered');
  return result;
}

/**
 * Render one page of an open pdf.js document to a JPEG at `target` (white background, width ≤ maxWidth and,
 * when given, height ≤ maxHeight). With maxBytes, quality and then scale step down until the JPEG fits (dense
 * text pages can otherwise exceed a client's size cap), on the blank retry as well. Written to a temp file and
 * renamed, so a crash, a full disk or a concurrent reader never sees a truncated JPEG at `target`.
 *
 * Blank guard: a render that comes out flat white although the page paints something (text, paths, images) is
 * retried once at scale 1; if it is still flat white, nothing is written and the result is 'blank', so a failed
 * render is never cached. A page that paints nothing is legitimately empty and is written as usual; a page that
 * is one solid non-white colour is real content and is written too.
 */
async function renderPageTo(
  pdf: PdfDoc,
  createCanvas: CreateCanvas,
  pageNo: number,
  target: string,
  maxWidth: number,
  quality: number,
  maxHeight?: number,
  maxBytes?: number,
): Promise<'written' | 'blank'> {
  const { writeFile } = await import('node:fs/promises');
  const page = await pdf.getPage(pageNo);
  const base = page.getViewport({ scale: 1 });
  const scaleFor = (cap: number) =>
    Math.min(cap, maxWidth / base.width, maxHeight ? maxHeight / base.height : Number.POSITIVE_INFINITY);
  const paintAt = async (scale: number): Promise<Canvas> => {
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      canvasContext: ctx as unknown as CanvasRenderingContext2D,
      viewport,
      canvas: canvas as unknown as HTMLCanvasElement,
    }).promise;
    return canvas;
  };
  let { jpeg, canvas: last } = await encodeWithin(paintAt, scaleFor(2), quality, maxBytes);
  if (flatWhiteCanvas(last) && (await pageHasPaint(page))) {
    const retryScale = scaleFor(1);
    const first = await paintAt(retryScale);
    if (flatWhiteCanvas(first)) {
      page.cleanup();
      return 'blank';
    }
    ({ jpeg, canvas: last } = await encodeWithin(
      (scale) => (scale === retryScale ? Promise.resolve(first) : paintAt(scale)),
      retryScale,
      quality,
      maxBytes,
    ));
  }
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, jpeg);
    await rename(tmp, target);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  page.cleanup();
  return 'written';
}

/**
 * Specific pages of a PDF as JPEGs, cached on disk under <project>/<doc>.<cacheName>/<n>.jpg — a cache of its
 * own, so a partial set never confuses renderPageImages' all-pages cache. Only uncached pages are rendered;
 * page numbers past the end of the document are skipped. A page that renders blank although it paints something
 * (see renderPageTo) is not cached and not returned; `onBlank` is told its number.
 */
export async function renderPages(
  doc: Pick<Document, 'projectId' | 'id' | 'filePath'>,
  pageNos: number[],
  opts: {
    cacheName: string;
    maxWidth: number;
    maxHeight?: number;
    quality: number;
    maxBytes?: number;
    onBlank?: (pageNo: number) => void;
  },
): Promise<SlideImage[]> {
  if (!doc.filePath || pageNos.length === 0) return [];
  const dir = path.join(doc.projectId, `${doc.id}.${opts.cacheName}`);
  await mkdir(filePath(dir), { recursive: true });
  const out: SlideImage[] = [];
  const missing: number[] = [];
  for (const n of pageNos) {
    const rel = path.join(dir, `${n}.jpg`);
    const cached = await stat(filePath(rel)).catch(() => null);
    if (cached && cached.size > 0) out.push({ pageNo: n, path: rel });
    else if (isBlankCached(dir, n)) opts.onBlank?.(n);
    else missing.push(n);
  }
  if (missing.length > 0) {
    const canvas = await loadPdfCanvas();
    const data = await readFile(filePath(doc.filePath));
    const pdf = await openPdf(data, { canvasFactory: canvas.CanvasFactory });
    try {
      for (const n of missing) {
        if (n < 1 || n > pdf.numPages) continue;
        const rel = path.join(dir, `${n}.jpg`);
        const result = await renderPageTo(
          pdf,
          canvas.createCanvas,
          n,
          filePath(rel),
          opts.maxWidth,
          opts.quality,
          opts.maxHeight,
          opts.maxBytes,
        );
        if (result === 'blank') {
          markBlank(dir, n);
          opts.onBlank?.(n);
          continue;
        }
        out.push({ pageNo: n, path: rel });
      }
    } finally {
      await pdf.destroy();
    }
  }
  return out.sort((a, b) => a.pageNo - b.pageNo);
}

/** data: URL for a stored JPEG, for the chat API's image parts. */
export async function slideDataUrl(rel: string): Promise<string> {
  const buf = await readFile(filePath(rel));
  return `data:image/jpeg;base64,${buf.toString('base64')}`;
}
