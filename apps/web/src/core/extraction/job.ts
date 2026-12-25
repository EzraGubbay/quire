// The `extract` background job: writes shadow per-page text to `page_extractions`. A deck with a PPTX original is
// read by `pptx-v1`; any other document with a PDF (a PDF-only deck, a `.key` or `.odp` original) by `pdf-v2`
// (layout v2 plus the cross-page passes). Next to either, a `pdf-v1` baseline mirrors what the MCP content loader
// derives from the PDF today, so the two can be compared. Nothing reads these rows yet and `document_pages` is
// never touched. A run whose document's PDF was replaced underneath it writes nothing and is retried.
//
// Pure over injected deps (`lib/extraction-job.ts` wires the real ones) so it runs without a database or disk. The
// handler acts on a document id only: it makes no assumption about who owns the document or who asked for the job.
import { createHash } from 'node:crypto';
import { PermanentJobError } from '@/core/jobs/queue';
import type { JobHandler } from '@/core/jobs/worker';
import type { ExpectedSource, ExtractionSet } from './commit';
import { PDF_V2_EXTRACTOR, PDF_V2_VERSION, type PdfV2PageInput, pdfV2Pages } from './pdf-v2';
import {
  ExtractionSkipped,
  type ExtractPayload,
  extractPayload,
  PDF_V1_VERSION,
  type PlanDoc,
  PPTX_FALLBACK_REASONS,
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

export type WriteIfCurrent = (
  doc: ExtractDoc,
  sets: ExtractionSet[],
  expected: ExpectedSource,
) => Promise<boolean>;

/**
 * The document's source changed during the run. Not permanent: the worker retries with a backoff, which keeps the
 * job live, so the enqueue of the replaced PDF dedupes onto it and the retry reads the new one.
 */
export class SourceChanged extends Error {
  constructor() {
    super('the PDF of the document changed during the run');
    this.name = 'SourceChanged';
  }
}

export interface ExtractDeps {
  loadDocument(id: string): Promise<ExtractDoc | undefined>;
  readFile(rel: string): Promise<Uint8Array>;
  openPdf(bytes: Uint8Array): Promise<PdfPages>;
  /** The pdf-v2 page reader (baseline and layout v2 input in one pass). */
  openPdfV2(bytes: Uint8Array): Promise<PdfV2Source>;
  readExtraction(documentId: string, extractor: Extractor, version: number): Promise<Extraction | undefined>;
  /** Writes all the sets, or nothing and false; see `writeExtractionsIfCurrent`. */
  writeIfCurrent: WriteIfCurrent;
  /**
   * Called once an extraction has been written, and for a deck over `maxPdfBytes` whose rows were already current.
   * It must not be needed for the job to count as done.
   */
  onExtracted?(documentId: string, requestedBy: string, userId?: string): Promise<void>;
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

/** What a run has read of its document so far: what a skip is decided from. */
interface RunRead {
  doc?: ExtractDoc;
  /** The PDF, once read. */
  pdf: ExpectedSource;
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

  const run = async (
    job: Parameters<JobHandler<unknown>>[0],
    ctx: Parameters<JobHandler<unknown>>[1],
    read: RunRead,
  ): Promise<void> => {
    const parsed = extractPayload.safeParse(job.payload);
    if (!parsed.success) throw new PermanentJobError('invalid extract payload');
    const { documentId, force, requestedBy }: ExtractPayload = parsed.data;
    const announce = async () => {
      try {
        // The follow-up runs for the same user as this job.
        await deps.onExtracted?.(documentId, requestedBy, ...(job.userId ? ([job.userId] as const) : []));
      } catch (err) {
        deps.log(`[extract] after-write hook failed (${(err as Error)?.name ?? 'Error'})`);
      }
    };
    const started = now();
    const overBudget = () => now() - started > maxRunMs;
    const checkpoint = async () => {
      ctx.signal.throwIfAborted();
      if (overBudget()) throw new ExtractionSkipped('time_budget', `over ${Math.round(maxRunMs / 1000)} s`);
      await yieldNow();
    };
    let wrote: { doc: ExtractDoc; expected: ExpectedSource } | undefined;
    const commit = async (doc: ExtractDoc, sets: ExtractionSet[], expected: ExpectedSource) => {
      ctx.signal.throwIfAborted();
      if (!(await deps.writeIfCurrent(doc, sets, expected))) throw new SourceChanged();
      // A set with no pages stored no rows, so none can be expected of it later.
      const present = sets
        .filter((s) => s.pages.length > 0)
        .map(({ extractor, version }) => ({ extractor, version }));
      wrote = { doc, expected: { ...expected, present } };
    };
    // The work is saved: a stop during the cooldown completes the job instead of releasing it to be redone.
    // A PDF attached after the write and before the job ends (a new one, or the same file again) drops the rows, and
    // its enqueue dedupes onto this still-running job: failing here leaves the job live, so it runs again.
    const cooldownAndRecheck = async () => {
      await cooldown(deps.cooldownMs ?? DEFAULT_COOLDOWN_MS, ctx.signal);
      if (!wrote || ctx.signal.aborted) return;
      if (!(await deps.writeIfCurrent(wrote.doc, [], wrote.expected))) throw new SourceChanged();
    };

    const runPdfV2 = async (doc: ExtractDoc, version: number): Promise<void> => {
      if (!doc.filePath) throw new ExtractionSkipped('no_pdf_rendering');
      const pageCount = doc.pageCount ?? 0;
      const tooLarge = (size: number) =>
        new ExtractionSkipped('pdf_too_large', `${Math.ceil(size / 1048576)} MiB`);
      if ((doc.fileSize ?? 0) > deps.maxPdfBytes) throw tooLarge(doc.fileSize ?? 0);
      let bytes: Uint8Array | undefined;
      try {
        bytes = await deps.readFile(doc.filePath);
      } catch (err) {
        if (isEnoent(err)) throw new ExtractionSkipped('no_pdf_rendering', 'the PDF file is missing');
        throw err;
      }
      // The recorded size may be null or stale: the bytes read are what counts.
      read.pdf = { pdfSize: bytes.byteLength };
      if (bytes.byteLength > deps.maxPdfBytes) throw tooLarge(bytes.byteLength);
      const sourceHash = sha256(bytes);
      const pdf = { pdfHash: sourceHash, pdfSize: bytes.byteLength };
      read.pdf = pdf;
      if (!force) {
        const [have, baseline] = await Promise.all([
          deps.readExtraction(documentId, PDF_V2_EXTRACTOR, version),
          deps.readExtraction(documentId, 'pdf-v1', PDF_V1_VERSION),
        ]);
        const current = (e: Extraction | undefined) =>
          e?.sourceHash === sourceHash && e.pages.length === pageCount;
        if (current(have) && current(baseline)) return;
      }
      const source = await deps.openPdfV2(bytes);
      bytes = undefined; // the reader holds its own copy: keep no PDF bytes through the page loop
      const raw: PdfV2PageInput[] = [];
      const baseline: ExtractedPage[] = [];
      try {
        for (let n = 1; n <= source.pageCount; n++) {
          await checkpoint();
          const next = await source.page(n);
          raw.push(next.page);
          baseline.push({
            pageNo: n,
            text: wellFormed(next.baseline.text),
            flags: {
              math: next.baseline.math,
              picture: next.baseline.figure,
              chart: false,
              smartArt: false,
              table: false,
            },
          });
        }
      } finally {
        await Promise.resolve(source.close()).catch(() => {});
      }
      const v2 = pdfV2Pages(raw).pages.map((p) => ({ ...p, text: wellFormed(p.text) }));
      await commit(
        doc,
        [
          { extractor: PDF_V2_EXTRACTOR, version, pages: v2, sourceHash },
          { extractor: 'pdf-v1', version: PDF_V1_VERSION, pages: baseline, sourceHash },
        ],
        pdf,
      );
      await announce();
      await cooldownAndRecheck();
    };

    /**
     * pptx-v1 cannot read this deck: read the PDF rendering with pdf-v2 instead, then end with the skip anyway.
     * The dead job (its dedupe key names the pptx-v1 version) is the record that pptx-v1 was tried; see
     * `pptxFallback`. A failed fallback costs only the fallback; a shutdown still stops the job.
     */
    const fallBack = async (skip: ExtractionSkipped, doc: ExtractDoc): Promise<never> => {
      if (PPTX_FALLBACK_REASONS.includes(skip.reason)) {
        try {
          await runPdfV2(doc, PDF_V2_VERSION);
        } catch (err) {
          // Ending with the skip would leave no live job to read the replaced PDF.
          if (ctx.signal.aborted || err instanceof SourceChanged) throw err;
          const why = err instanceof ExtractionSkipped ? err.reason : ((err as Error)?.name ?? 'Error');
          deps.log(`[extract] pdf-v2 fallback failed (${why})`);
        }
      }
      throw skip;
    };

    const doc = await deps.loadDocument(documentId);
    if (!doc) throw new ExtractionSkipped('document_gone');
    read.doc = doc;
    const plan = planExtraction(doc);
    if ('skip' in plan) throw new ExtractionSkipped(plan.skip, plan.detail);
    if (plan.extractor === PDF_V2_EXTRACTOR) return runPdfV2(doc, plan.version);
    // A run-time skip that leaves the PDF readable goes through `fallBack`.
    const pageCount = doc.pageCount ?? 0;
    const originalPath = doc.originalPath;
    if (!originalPath || !doc.filePath) throw new ExtractionSkipped('no_pdf_rendering');

    let original: Uint8Array;
    try {
      original = await deps.readFile(originalPath);
    } catch (err) {
      if (isEnoent(err)) return fallBack(new ExtractionSkipped('original_missing'), doc);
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
      if (haveOk && pdfTooBig) {
        // Nothing to write, but a new rendering may have put the upload text back in the page rows.
        await announce();
        return;
      }
      if (haveOk && baseline?.pages.length === pageCount && baseline.sourceHash !== null) {
        // The baseline is current only while it was read from the PDF the document holds now. The bytes live in this
        // block only, so they are not held through the PPTX parse; an unreadable PDF falls through and phase 2
        // reports it without costing the PPTX text.
        try {
          const pdf = await deps.readFile(doc.filePath);
          const pdfHash = sha256(pdf);
          read.pdf = { pdfHash, pdfSize: pdf.byteLength };
          if (pdfHash === baseline.sourceHash) return;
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
      const skip = err instanceof PptxError ? new ExtractionSkipped('pptx_unreadable', err.code) : err;
      if (skip instanceof ExtractionSkipped) return fallBack(skip, doc);
      throw err;
    }

    // Phase 2: the baseline. Its failure never fails the job.
    let baseline: ExtractedPage[] | undefined;
    let pdfHash = '';
    let phase2: ExpectedSource = {};
    if (!pdfTooBig) {
      let analyzer: PdfPages | undefined;
      try {
        const pdf = await deps.readFile(doc.filePath);
        pdfHash = sha256(pdf);
        phase2 = { pdfHash, pdfSize: pdf.byteLength };
        read.pdf = phase2;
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

    const sets: ExtractionSet[] = [
      { extractor: plan.extractor, version: plan.version, pages: pptxPages, sourceHash },
    ];
    if (baseline) {
      sets.push({ extractor: 'pdf-v1', version: PDF_V1_VERSION, pages: baseline, sourceHash: pdfHash });
    }
    // Checked against the PDF whenever it was read, even when analysing it failed.
    await commit(doc, sets, phase2);
    await announce();
    await cooldownAndRecheck();
  };

  return async (job, ctx) => {
    const read: RunRead = { pdf: {} };
    try {
      await run(job, ctx, read);
    } catch (err) {
      // A skip ends the job for good, and the enqueue of a PDF replaced during the run deduped onto it.
      if (err instanceof ExtractionSkipped && read.doc && !ctx.signal.aborted) {
        if (!(await deps.writeIfCurrent(read.doc, [], read.pdf))) throw new SourceChanged();
      }
      throw err;
    }
  };
}
