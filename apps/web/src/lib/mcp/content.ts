// Turns a course file into MCP content every Claude client can actually read. A PDF returned as an embedded
// `application/pdf` blob is opaque to most clients (Claude Code saves it to disk; chat clients show it as a
// binary attachment or drop it), so the default representation is the page text with `--- Page N ---`
// markers — the one form every client (Claude Code, Desktop/claude.ai, voice) passes to the model. Page images
// are opt-in (get_page_images): small JPEGs for figures, unverified in voice and dropped by the API connector.
// The pure helpers (parsePageSpec, formatRanges, buildTextResult) unit-test without a DB.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  formatRanges,
  loadPageContent as loadCorePageContent,
  MAX_ON_THE_FLY_BYTES,
  type PageContent,
  type PageHeading,
  type PageTextDeps,
  parsePageSpec,
  pastEnd,
  SPARSE_CHARS,
} from '@/core/content/page-text';
import { readUploadPages } from '@/core/extraction/pages-store';
import { type ExtractionMcpMode, getExtractionMcpMode } from '@/core/extraction/settings';
import { readExtraction } from '@/core/extraction/store';
import { db } from '@/db/client';
import type { Document } from '@/db/schema';
import { getDocument, getDocumentPages } from '@/lib/documents';
import { filePath, readStoredFile } from '@/lib/files';
import { openPdfAnalyzer } from '@/lib/pdf';
import { MCP_IMAGE_CACHE, renderPages } from '@/lib/slides';
import { UserFacingError } from '@/lib/user-error';
import { resolveInScope } from './resolve';
import { COURSE_SCOPE, type McpScope } from './scope';

/**
 * Characters of page text per get_file call. Hebrew and math cost more tokens per character than English,
 * so 20k keeps a call well under Claude Code's 25k-token MCP cap and claude.ai's ~150k-character cap.
 */
const envBudget = Number(process.env.MCP_TEXT_BUDGET_CHARS);
export const TEXT_BUDGET = Number.isFinite(envBudget) && envBudget >= 1000 ? envBudget : 20_000;
/** Page images per get_page_images call (rendering is ~1–3 s/page on the Pi). */
export const MAX_IMAGES_PER_CALL = 4;
/**
 * Base64 characters of images per call. claude.ai caps a tool result at ~150k characters and may count image
 * data, so stop adding images past this (a call always returns at least one).
 */
export const IMAGE_B64_BUDGET = 100_000;
/** Per-image JPEG cap: 72 KB → ~96k base64 characters, under IMAGE_B64_BUDGET and claude.ai's ~150k cap. */
export const IMAGE_MAX_BYTES = 72_000;
/** Without a stored page count, cap page selections here (renderPages skips pages past the real end). */
export const UNKNOWN_PAGE_CAP = 2000;

export type { PageContent };
// Moved to core/content/page-text.ts, re-exported so existing importers keep working.
export { formatRanges, MAX_ON_THE_FLY_BYTES, parsePageSpec, pastEnd, SPARSE_CHARS };

export interface TextResult {
  text: string;
  /** Pages whose text is in `text`. */
  shown: number[];
  /** Requested pages left out for the budget — the next call's `pages`. */
  remaining: number[];
  /** Shown pages with (almost) no extractable text: figures, diagrams, scans. */
  sparse: number[];
  /** Shown pages that have text and also embedded images / figures the text cannot carry. */
  figures: number[];
  /** Shown pages whose formulas (fractions, sums, limits) are flattened in the text. */
  math: number[];
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: C0 and C1 controls (NEL, U+0085, included) are not \s.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

/** A slide title as one safe header line: controls and whitespace collapsed, no run of dashes that could fake a page break. */
function cleanTitle(raw: string): string {
  const t = raw.replace(CONTROL_CHARS, ' ').replace(/\s+/g, ' ').replace(/-{3,}/g, '-').trim();
  if (t.length <= 120) return t;
  // Don't split a surrogate pair (math letters such as U+1D465 are outside the BMP), as buildTextResult does.
  const end = /[\uD800-\uDBFF]/.test(t.charAt(118)) ? 118 : 119;
  return `${t.slice(0, end)}\u2026`;
}

/**
 * The marker that starts a page. A legacy page (no heading) is `--- Page N ---`; a page served from the new
 * extraction may add its slide title and a pointer to its image. With neither it equals the legacy header.
 */
export function pageHeader(n: number, h?: PageHeading): string {
  const title = h?.title ? cleanTitle(h.title) : '';
  return `--- Page ${n}${title ? ` \u00b7 ${title}` : ''}${h?.figure ? ` [figure: get_page_images pages=${n}]` : ''} ---`;
}

/**
 * Lay out page texts for the model: a header, `--- Page N ---` sections in order, and footers that say how to
 * get the rest and which pages are figures. Stops before the budget is exceeded (always shows ≥ 1 page; a
 * single over-budget page is cut and says so).
 */
export function buildTextResult(input: {
  title: string;
  courseName: string;
  pageCount: number;
  pageTexts: (pageNo: number) => string;
  wanted: number[];
  budget?: number;
  /** Pages known to draw embedded images / figures. */
  figurePages?: (pageNo: number) => boolean;
  /** Pages known to be math-heavy. */
  mathPages?: (pageNo: number) => boolean;
  /** Title and figure marker for a page served from the new extraction; undefined keeps the plain header. */
  pageHeading?: (pageNo: number) => PageHeading | undefined;
  /** The page selection named pages after the last one. */
  pastEnd?: boolean;
}): TextResult {
  const budget = input.budget ?? TEXT_BUDGET;
  const shown: number[] = [];
  const sparse: number[] = [];
  const figures: number[] = [];
  const math: number[] = [];
  const sections: string[] = [];
  let used = 0;
  let k = 0;
  let cutPage: number | undefined;
  for (; k < input.wanted.length; k++) {
    const n = input.wanted[k] as number;
    const body = input.pageTexts(n).trim();
    let block = `${pageHeader(n, input.pageHeading?.(n))}\n${body || '[no extractable text on this page]'}\n`;
    if (used + block.length > budget) {
      if (shown.length > 0) break;
      // Don't split a surrogate pair (math alphanumerics like 𝑥 are outside the BMP).
      const end = /[\uD800-\uDBFF]/.test(block.charAt(budget - 1)) ? budget - 1 : budget;
      block = `${block.slice(0, end)}\n[… page ${n} cut at ${budget} characters]\n`;
      cutPage = n;
    }
    sections.push(block);
    used += block.length;
    shown.push(n);
    if (body.length < SPARSE_CHARS) sparse.push(n);
    else if (input.figurePages?.(n)) figures.push(n);
    if (input.mathPages?.(n)) math.push(n);
  }
  const remaining = input.wanted.slice(k);
  // Said in the header as well as the footer: a client that keeps only the head (or only the tail) still sees it.
  const leftOut =
    remaining.length > 0
      ? ` · NOT shown (text budget): page${remaining.length === 1 ? '' : 's'} ${formatRanges(remaining)}; call get_file again with pages="${formatRanges(remaining)}"`
      : '';
  const cutNote = cutPage === undefined ? '' : ` · page ${cutPage} cut at ${budget} characters`;
  const endNote = input.pastEnd ? ` · the file ends at page ${input.pageCount}` : '';
  const lines = [
    `# ${input.title}`,
    `Course: ${input.courseName} · ${input.pageCount} page${input.pageCount === 1 ? '' : 's'} · showing ${
      shown.length === 0 ? 'no pages' : `page${shown.length === 1 ? '' : 's'} ${formatRanges(shown)}`
    }${leftOut}${cutNote}${endNote}`,
    '',
    ...sections,
  ];
  if (remaining.length > 0) {
    lines.push(
      `[More pages: page${remaining.length === 1 ? '' : 's'} ${formatRanges(remaining)} left out for the text budget. ` +
        `Call get_file again with pages="${formatRanges(remaining)}".]`,
    );
  }
  if (sparse.length > 0) {
    lines.push(
      `[Pages ${formatRanges(sparse)} have little or no text (figures, diagrams or scans). ` +
        `Call get_page_images with pages="${formatRanges(sparse)}" to see them.]`,
    );
  }
  if (figures.length > 0) {
    lines.push(
      `[Pages ${formatRanges(figures)} contain images or figures that this text does not include. ` +
        `Call get_page_images with pages="${formatRanges(figures)}" to see them.]`,
    );
  }
  if (math.length > 0) {
    lines.push(
      `[Pages ${formatRanges(math)} contain formulas whose layout (fractions, sums, limits) is flattened in ` +
        `this text. Call get_page_images with pages="${formatRanges(math)}" to read them exactly.]`,
    );
  }
  return { text: lines.join('\n'), shown, remaining, sparse, figures, math };
}

export interface LoadedDoc {
  doc: Document;
  courseName: string;
  slug: string;
}

export async function loadDoc(course: string, fileId: string, scope: McpScope): Promise<LoadedDoc> {
  const project = await resolveInScope(scope, course);
  if (!project) throw new UserFacingError(`No ${scope.noun} found for "${course}"`);
  const doc = await getDocument(project.id, fileId);
  if (!doc) throw new UserFacingError(`No file "${fileId}" in ${scope.noun} "${project.slug}"`);
  return { doc, courseName: project.name, slug: project.slug };
}

/** The disk side of the page-text cache, and the real PDF and database access, bound for the core loader. */
function pageTextDeps(): PageTextDeps {
  return {
    // While document_pages holds the v2 text, the legacy path keeps serving the text written at upload.
    storedPages: async (id) => (await readUploadPages(db, id)) ?? getDocumentPages(id),
    readExtraction: (id, extractor, version) => readExtraction(db, id, extractor, version),
    log: (message) => console.warn(message),
    readFile: (rel) => readStoredFile(rel),
    openPdf: (bytes) => openPdfAnalyzer(bytes, SPARSE_CHARS),
    async readCache(rel) {
      try {
        return await readFile(filePath(rel), 'utf8');
      } catch {
        return null;
      }
    },
    /** Temp file + rename, so a concurrent reader never sees half a cache. A failed write only costs a re-extract. */
    async writeCache(rel, json) {
      const target = filePath(rel);
      const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(tmp, json);
        await rename(tmp, target);
      } catch {
        await rm(tmp, { force: true }).catch(() => undefined);
      }
    },
  };
}

/**
 * The system-wide `extraction.mcp` setting, read on every call so a switch takes effect on the next read. Any
 * failure reads as legacy: serving the old text is always safe.
 */
async function mcpMode(): Promise<ExtractionMcpMode> {
  try {
    return await getExtractionMcpMode(db);
  } catch (err) {
    console.warn('[content] extraction mode unreadable', (err as Error)?.name ?? 'Error');
    return 'legacy';
  }
}

/**
 * Page text and figure/math flags for a get_file call; see core/content/page-text.ts. Only the course scope can
 * be served the new extraction (when the setting says so): the research server passes its own scope, or none,
 * and always gets legacy text without reading the setting.
 */
export async function loadPageContent(
  doc: Document,
  pages?: string,
  budget: number = TEXT_BUDGET,
  opts: { scope?: McpScope } = {},
): Promise<PageContent> {
  const mode = opts.scope?.kind === 'course' ? await mcpMode() : 'legacy';
  return loadCorePageContent(doc, { pages, budget, mode }, pageTextDeps());
}

/** JPEG page images as base64, in page order (cached on disk after the first render). A page that rendered blank
 *  is returned as `{ pageNo, blank: true }` with no image, and is not cached. */
export async function loadPageImages(
  doc: Document,
  pageNos: number[],
): Promise<Array<{ pageNo: number; data: string } | { pageNo: number; blank: true }>> {
  // 1024×1568 max, q60, shrunk until ≤ IMAGE_MAX_BYTES (one image always fits the per-call budget). The file
  // size in the cache name invalidates it when the PDF is replaced; v3 drops renders cached before the blank
  // guard and the bundled-font fix.
  const blanks: number[] = [];
  const imgs = await renderPages(doc, pageNos, {
    cacheName: `${MCP_IMAGE_CACHE}-${doc.fileSize ?? 0}`,
    maxWidth: 1024,
    maxHeight: 1568,
    quality: 60,
    maxBytes: IMAGE_MAX_BYTES,
    onBlank: (n) => blanks.push(n),
  });
  const rendered = await Promise.all(
    imgs.map(async (img) => ({
      pageNo: img.pageNo,
      data: (await readStoredFile(img.path)).toString('base64'),
    })),
  );
  return [...rendered, ...blanks.map((pageNo) => ({ pageNo, blank: true as const }))].sort(
    (a, b) => a.pageNo - b.pageNo,
  );
}
