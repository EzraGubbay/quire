// The `extract` background job: reads a deck's original PPTX and its PDF rendering and writes shadow per-page text to
// `page_extractions`: `pptx-v1` (the new reader) and `pdf-v1` (a baseline that mirrors what the MCP content loader
// derives from the PDF today, so the two can be compared). Nothing reads these rows yet and `document_pages` is
// never touched.
//
// Pure over injected deps (`lib/extraction-job.ts` wires the real ones) so it runs without a database or disk. The
// handler acts on a document id only: it makes no assumption about who owns the document or who asked for the job.
import { createHash } from 'node:crypto';
import { PermanentJobError } from '@/core/jobs/queue';
import type { JobHandler } from '@/core/jobs/worker';
import type { PdfV2PageInput } from './pdf-v2';
import {
  ExtractionSkipped,
  type ExtractPayload,
  extractPayload,
  PDF_V1_VERSION,
  type PlanDoc,
  planExtraction,
  wellFormed,
} from './plan';
import { DEFAULT_ZIP_LIMITS, openPptx, PptxError, pptxSlides, type ZipLimits } from './pptx';
import type { ExtractedPage, Extraction, Extractor } from './store';

/**
 * A per-part cap tighter than the reader's default: a parsed part costs about 70x its size in heap, and the job
 * shares a small machine with everything else. A deck over it is skipped as `pptx_unreadable: zip_limits`.
 */
export const EXTRACT_ZIP_LIMITS: ZipLimits = { ...DEFAULT_ZIP_LIMITS, maxEntryBytes: 2 * 1024 * 1024 };
export const DEFAULT_MAX_RUN_MS = 10 * 60_000;
export const DEFAULT_COOLDOWN_MS = 500;

export type ExtractDoc = PlanDoc & { id: string; fileSize: number | null };

/** The slice of the PDF analyzer the baseline needs. */
export interface PdfPages {
  pageCount: number;
  page(pageNo: number): Promise<{ text: string; figure: boolean; math: boolean }>;
  close(): Promise<unknown> | unknown;
}

/** One page as the pdf-v2 reader returns it: the pdf-v1 baseline and the input of the pdf-v2 passes. */
export interface PdfV2ReadPage {
  baseline: { text: string; figure: boolean; math: boolean };
  page: PdfV2PageInput;
}

/** The page reader behind pdf-v2: one pass over each page yields both the baseline and the layout v2 input. */
export interface PdfV2Source {
  pageCount: number;
  page(pageNo: number): Promise<PdfV2ReadPage>;
  close(): Promise<unknown> | unknown;
}

export type WriteExtraction = (
  documentId: string,
  extractor: Extractor,
  version: number,
  pages: ExtractedPage[],
  opts: { sourceHash: string },
) => Promise<number>;

export interface ExtractDeps {
  loadDocument(id: string): Promise<ExtractDoc | undefined>;
  readFile(rel: string): Promise<Uint8Array>;
  openPdf(bytes: Uint8Array): Promise<PdfPages>;
  readExtraction(documentId: string, extractor: Extractor, version: number): Promise<Extraction | undefined>;
  writeExtraction: WriteExtraction;
  /** The baseline is skipped for a PDF over this many bytes (the content loader does not analyse it either). */
  maxPdfBytes: number;
  log(message: string): void;
  zipLimits?: ZipLimits;
  /** Let the event loop run (the worker's heartbeat needs it). Default: setImmediate. */
  yieldNow?: () => Promise<void>;
  now?: () => number;
  maxRunMs?: number;
  cooldownMs?: number;
  /** Wait `ms`, resolving early when `signal` aborts. */
  cooldown?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const defaultYield = () => new Promise<void>((resolve) => setImmediate(resolve));
const defaultCooldown = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted || ms <= 0) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });

const isEnoent = (err: unknown) => (err as { code?: string } | null)?.code === 'ENOENT';

export function createExtractHandler(deps: ExtractDeps): JobHandler<unknown> {
  const yieldNow = deps.yieldNow ?? defaultYield;
  const now = deps.now ?? Date.now;
  const maxRunMs = deps.maxRunMs ?? DEFAULT_MAX_RUN_MS;
  const cooldown = deps.cooldown ?? defaultCooldown;
  const zipLimits = deps.zipLimits ?? EXTRACT_ZIP_LIMITS;

  return async (job, ctx) => {
    const parsed = extractPayload.safeParse(job.payload);
    if (!parsed.success) throw new PermanentJobError('invalid extract payload');
    const { documentId, force }: ExtractPayload = parsed.data;
    const started = now();
    const overBudget = () => now() - started > maxRunMs;
    const checkpoint = async () => {
      ctx.signal.throwIfAborted();
      if (overBudget()) throw new ExtractionSkipped('time_budget', `over ${Math.round(maxRunMs / 1000)} s`);
      await yieldNow();
    };

    const doc = await deps.loadDocument(documentId);
    if (!doc) throw new ExtractionSkipped('document_gone');
    const plan = planExtraction(doc);
    if ('skip' in plan) throw new ExtractionSkipped(plan.skip, plan.detail);
    // pdf-v2 will be tried here when the PPTX extractor skips at run time (see planExtraction).
    const pageCount = doc.pageCount ?? 0;
    const originalPath = doc.originalPath;
    if (!originalPath || !doc.filePath) throw new ExtractionSkipped('no_pdf_rendering');

    let original: Uint8Array;
    try {
      original = await deps.readFile(originalPath);
    } catch (err) {
      if (isEnoent(err)) throw new ExtractionSkipped('original_missing');
      throw err;
    }
    const sourceHash = sha256(original);
    const pdfTooBig = (doc.fileSize ?? 0) > deps.maxPdfBytes;

    if (!force) {
      const [have, baseline] = await Promise.all([
        deps.readExtraction(documentId, plan.extractor, plan.version),
        pdfTooBig ? undefined : deps.readExtraction(documentId, 'pdf-v1', PDF_V1_VERSION),
      ]);
      const haveOk = have?.sourceHash === sourceHash && have.pages.length === pageCount;
      if (haveOk && pdfTooBig) return;
      if (haveOk && baseline?.pages.length === pageCount && baseline.sourceHash !== null) {
        // The baseline is current only while it was read from the PDF the document holds now. The bytes live in this
        // block only, so they are not held through the PPTX parse; an unreadable PDF falls through and phase 2
        // reports it without costing the PPTX text.
        try {
          if (sha256(await deps.readFile(doc.filePath)) === baseline.sourceHash) return;
        } catch {
          // fall through: phase 2 reports it
        }
      }
    }

    // Phase 1: the PPTX text. Any PptxError means this deck cannot be read: never mix partial PPTX text with anything.
    const pptxPages: ExtractedPage[] = [];
    try {
      const pkg = openPptx(original, zipLimits);
      if (pkg.visibleCount !== pageCount) {
        throw new ExtractionSkipped(
          'slide_count_mismatch',
          `visible ${pkg.visibleCount}, PDF pages ${pageCount}`,
        );
      }
      for (const slide of pptxSlides(pkg)) {
        await checkpoint();
        if (slide.page === null) continue;
        const page: ExtractedPage = {
          pageNo: slide.page,
          text: wellFormed(slide.text),
          flags: slide.flags,
        };
        if (slide.title) page.title = wellFormed(slide.title);
        pptxPages.push(page);
      }
    } catch (err) {
      if (err instanceof PptxError) throw new ExtractionSkipped('pptx_unreadable', err.code);
      throw err;
    }

    // Phase 2: the baseline. Its failure never fails the job.
    let baseline: ExtractedPage[] | undefined;
    let pdfHash = '';
    if (!pdfTooBig) {
      let analyzer: PdfPages | undefined;
      try {
        const pdf = await deps.readFile(doc.filePath);
        pdfHash = sha256(pdf);
        analyzer = await deps.openPdf(pdf);
        const pages: ExtractedPage[] = [];
        for (let n = 1; n <= analyzer.pageCount; n++) {
          await checkpoint();
          const a = await analyzer.page(n);
          pages.push({
            pageNo: n,
            text: wellFormed(a.text),
            flags: { math: a.math, picture: a.figure, chart: false, smartArt: false, table: false },
          });
        }
        baseline = pages;
      } catch (err) {
        // A shutdown must stop the job; anything else (including the run budget running out here) only costs the
        // baseline: the PPTX text is already complete and is still written below.
        if (ctx.signal.aborted) throw err;
        deps.log(`[extract] pdf-v1 baseline failed (${(err as Error)?.name ?? 'Error'})`);
      } finally {
        await Promise.resolve(analyzer?.close()).catch(() => {});
      }
    }

    ctx.signal.throwIfAborted();
    await deps.writeExtraction(documentId, plan.extractor, plan.version, pptxPages, { sourceHash });
    if (baseline) {
      ctx.signal.throwIfAborted();
      await deps.writeExtraction(documentId, 'pdf-v1', PDF_V1_VERSION, baseline, { sourceHash: pdfHash });
    }
    // The work is saved: a stop during the cooldown completes the job instead of releasing it to be redone.
    await cooldown(deps.cooldownMs ?? DEFAULT_COOLDOWN_MS, ctx.signal);
  };
}
