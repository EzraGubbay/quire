// The page text and figure/math flags behind get_file: parse a page selection, then load the text for the
// wanted pages. Disk, PDF and database access are injected (PageTextDeps), so this module stays free of Next and
// `@/lib`; lib/mcp/content.ts binds the real ones.

import type { PdfPages } from '@/core/extraction/job';
import type { Document } from '@/db/schema';

/** A page with less extractable text than this is treated as a figure / scan. */
export const SPARSE_CHARS = 40;
/** Don't extract text on the fly from PDFs bigger than this (pages are normally stored at upload). */
export const MAX_ON_THE_FLY_BYTES = 60 * 1024 * 1024;
/**
 * Bump when the extractor's output changes: it is part of the on-disk cache name. Only legacy text is cached
 * (v2 rows live in the database), so the name carries the source: `-legacy-`.
 */
export const TEXT_CACHE_VERSION = 2;

export const range = (a: number, b: number): number[] => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/**
 * Parse a page selection like "3", "2-5", "1-3,7" or "10-" (to the end) into sorted, de-duplicated page
 * numbers clamped to the document. Empty/undefined means every page.
 */
export function parsePageSpec(spec: string | undefined, pageCount: number): number[] {
  if (pageCount < 1) return [];
  if (!spec?.trim()) return range(1, pageCount);
  const out = new Set<number>();
  for (const raw of spec.split(',')) {
    const part = raw.trim();
    if (!part) continue;
    const m = /^(\d+)\s*(?:-\s*(\d*))?$/.exec(part);
    if (!m) throw new Error(`Bad page range "${part}". Use e.g. "3", "2-5", "1-3,7" or "10-".`);
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : m[2] === '' ? pageCount : Number(m[2]);
    if (a < 1 || b < a) throw new Error(`Bad page range "${part}".`);
    for (let i = a; i <= Math.min(b, pageCount); i++) out.add(i);
  }
  if (out.size === 0) throw new Error(`No pages in "${spec}": this file has ${pageCount} page(s).`);
  return [...out].sort((x, y) => x - y);
}

/** [1,2,3,7,9,10] → "1-3,7,9-10" (round-trips through parsePageSpec). */
export function formatRanges(pages: number[]): string {
  const parts: string[] = [];
  let i = 0;
  while (i < pages.length) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === (pages[j] as number) + 1) j++;
    parts.push(i === j ? `${pages[i]}` : `${pages[i]}-${pages[j]}`);
    i = j + 1;
  }
  return parts.join(',');
}

export interface PageContent {
  pageCount: number;
  /** The requested pages (parsePageSpec of the selection). */
  wanted: number[];
  /** Text by page number, for at least every page the budget will show. */
  texts: Map<number, string>;
  figures: Set<number>;
  math: Set<number>;
}

export type CachedPage = { t: string; f?: 1; m?: 1 };
export type TextCache = { v: number; pages: Record<string, CachedPage> };

export interface PageTextDeps {
  /** The rows stored at upload (`document_pages`). */
  storedPages(documentId: string): Promise<{ pageNo: number; text: string }[]>;
  readFile(rel: string): Promise<Uint8Array>;
  /** Opens the PDF analyzer (with SPARSE_CHARS). */
  openPdf(bytes: Uint8Array): Promise<PdfPages>;
  /** The cache file's text, or null when it is missing or unreadable. */
  readCache(rel: string): Promise<string | null>;
  /** Writes the cache atomically; a failed write is swallowed (it only costs a re-extract). */
  writeCache(rel: string, json: string): Promise<void>;
}

export type PageTextDoc = Pick<Document, 'id' | 'projectId' | 'filePath' | 'fileSize' | 'pageCount'>;

/** <project>/<doc>.mcp-text-v<N>-legacy-<size>.json: the version and the file size invalidate it. */
export const textCachePath = (doc: Pick<Document, 'projectId' | 'id' | 'fileSize'>): string =>
  `${doc.projectId}/${doc.id}.mcp-text-v${TEXT_CACHE_VERSION}-legacy-${doc.fileSize ?? 0}.json`;

async function readTextCache(deps: PageTextDeps, rel: string): Promise<TextCache> {
  try {
    const raw = await deps.readCache(rel);
    const parsed = raw === null ? undefined : (JSON.parse(raw) as TextCache);
    if (parsed?.v === TEXT_CACHE_VERSION && parsed.pages && typeof parsed.pages === 'object') return parsed;
  } catch {
    // unreadable: start over
  }
  return { v: TEXT_CACHE_VERSION, pages: {} };
}

/**
 * Page text and figure/math flags for a get_file call. The text is re-extracted from the PDF with the
 * current extractor (reading order for right-to-left text, real word gaps, image detection) rather than taken
 * from `document_pages`, whose rows were written by whatever extractor ran at upload. Only as many of the
 * wanted pages as the text budget can show are analysed, and each analysed page is cached on disk. The stored
 * rows remain the fallback when the PDF is missing, too large or unreadable.
 */
export async function loadPageContent(
  doc: PageTextDoc,
  opts: { pages?: string; budget: number },
  deps: PageTextDeps,
): Promise<PageContent> {
  const { pages, budget } = opts;
  const rows = await deps.storedPages(doc.id);
  const texts = new Map(rows.map((r) => [r.pageNo, r.text]));
  const figures = new Set<number>();
  const math = new Set<number>();
  const tooLarge = (doc.fileSize ?? 0) > MAX_ON_THE_FLY_BYTES;
  if (!doc.filePath || tooLarge) {
    if (doc.filePath && rows.length === 0) {
      throw new Error('No stored text for this large PDF. Use get_page_images to read its pages.');
    }
    const pageCount = doc.pageCount ?? texts.size;
    return { pageCount, wanted: parsePageSpec(pages, pageCount), texts, figures, math };
  }

  const source = doc.filePath;
  const cacheRel = textCachePath(doc);
  const cache = await readTextCache(deps, cacheRel);
  let analyzer: PdfPages | undefined;
  const open = async (): Promise<PdfPages> => {
    analyzer ??= await deps.openPdf(await deps.readFile(source));
    return analyzer;
  };
  let added = 0;
  try {
    let pageCount = doc.pageCount ?? rows.length;
    if (pageCount < 1) pageCount = (await open()).pageCount;
    const wanted = parsePageSpec(pages, pageCount);
    try {
      let used = 0;
      for (const n of wanted) {
        let page: CachedPage | undefined = cache.pages[n];
        if (!page) {
          const pdf = await open();
          if (n > pdf.pageCount) break;
          const fresh = await pdf.page(n);
          page = { t: fresh.text, ...(fresh.figure ? { f: 1 } : {}), ...(fresh.math ? { m: 1 } : {}) };
          cache.pages[n] = page;
          added++;
        }
        texts.set(n, page.t);
        if (page.f) figures.add(n);
        if (page.m) math.add(n);
        // buildTextResult stops at the first page that overflows the budget; nothing later is shown.
        used += page.t.length;
        if (used > budget) break;
      }
    } catch (err) {
      // Unreadable PDF: the stored text stands in. With nothing stored there is nothing to fall back to.
      if (rows.length === 0) throw err;
    }
    return { pageCount, wanted, texts, figures, math };
  } finally {
    await Promise.resolve(analyzer?.close()).catch(() => undefined);
    if (added > 0) await deps.writeCache(cacheRel, JSON.stringify(cache));
  }
}
