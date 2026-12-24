import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { PermanentJobError } from '@/core/jobs/queue';
import type { Job } from '@/db/schema';
import { para, sp, tinyPptx } from '@/lib/testing/tiny-pptx';
import type { ExpectedSource } from './commit';
import {
  createExtractHandler,
  type ExtractDeps,
  type ExtractDoc,
  type PdfPages,
  type PdfV2Source,
  SourceChanged,
} from './job';
import { PDF_V2_VERSION } from './pdf-v2';
import { ExtractionSkipped, PDF_V1_VERSION } from './plan';
import { PPTX_READER_VERSION } from './pptx';
import type { ExtractedPage, Extraction } from './store';

const ID = '11111111-1111-4111-8111-111111111111';
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const slide = (text: string, show = true) => ({ shapes: [sp([para(text)])], show });
const PDF = new Uint8Array([1, 2, 3, 4]);

const baseDoc = (over: Partial<ExtractDoc> = {}): ExtractDoc => ({
  id: ID,
  kind: 'pdf',
  filePath: 'p/d.pdf',
  originalPath: 'p/d.original.pptx',
  pageCount: 2,
  fileSize: PDF.byteLength,
  ...over,
});

interface Rig {
  deps: ExtractDeps;
  writes: { extractor: string; version: number; pages: ExtractedPage[]; sourceHash: string }[];
  /** Every guarded write asked for: the extractors of its sets and what it expected of the source. */
  commits: { sets: string[]; expected: ExpectedSource }[];
  log: ReturnType<typeof vi.fn>;
  openPdf: ReturnType<typeof vi.fn>;
  openPdfV2: ReturnType<typeof vi.fn>;
  readExtraction: ReturnType<typeof vi.fn>;
}
function rig(opts: {
  doc?: ExtractDoc | undefined;
  original?: Uint8Array | Error;
  analyzer?: PdfPages | Error;
  source?: PdfV2Source | Error;
  existing?: Record<string, Extraction>;
  deps?: Partial<ExtractDeps>;
  /** The document no longer holds what the job read. */
  stale?: () => boolean;
}): Rig {
  const writes: Rig['writes'] = [];
  const commits: Rig['commits'] = [];
  const log = vi.fn();
  const doc = 'doc' in opts ? opts.doc : baseDoc();
  const analyzer: PdfPages =
    opts.analyzer instanceof Error || opts.analyzer === undefined
      ? {
          pageCount: 2,
          page: async (n) => ({ text: `pdf ${n}`, figure: n === 2, math: false }),
          close: async () => {},
        }
      : opts.analyzer;
  const openPdf = vi.fn(async () => {
    if (opts.analyzer instanceof Error) throw opts.analyzer;
    return analyzer;
  });
  const source: PdfV2Source =
    opts.source instanceof Error || opts.source === undefined
      ? {
          pageCount: 2,
          page: async (n) => ({
            baseline: { text: `pdf ${n}`, figure: n === 2, math: false },
            page: {
              pageNo: n,
              width: 595,
              height: 842,
              text: `v2 ${n}`,
              math: n === 1,
              unmapped: 0,
              placements: [],
            },
          }),
          close: async () => {},
        }
      : opts.source;
  const openPdfV2 = vi.fn(async () => {
    if (opts.source instanceof Error) throw opts.source;
    return source;
  });
  const readExtraction = vi.fn(async (_d: string, extractor: string, version: number) => {
    return opts.existing?.[`${extractor}@${version}`];
  });
  const original = opts.original ?? tinyPptx([slide('one'), slide('hidden', false), slide('two')]);
  const deps: ExtractDeps = {
    loadDocument: async () => doc,
    readFile: async (rel) => {
      if (rel.includes('original')) {
        if (original instanceof Error) throw original;
        return original;
      }
      return PDF;
    },
    openPdf,
    openPdfV2,
    readExtraction,
    writeIfCurrent: async (_doc, sets, expected) => {
      commits.push({ sets: sets.map((s) => s.extractor), expected });
      if (opts.stale?.()) return false;
      writes.push(...sets);
      return true;
    },
    maxPdfBytes: 1000,
    log,
    yieldNow: async () => {},
    cooldownMs: 0,
    ...opts.deps,
  };
  return { deps, writes, commits, log, openPdf, openPdfV2, readExtraction };
}

const run = (r: Rig, payload: unknown = { documentId: ID }, signal = new AbortController().signal) =>
  createExtractHandler(r.deps)({ payload } as unknown as Job & { payload: unknown }, {
    signal,
    workerId: 'w',
    heartbeat: async () => true,
  });

describe('extract job handler', () => {
  it('writes pptx-v1 by PDF page (hidden slide skipped) and the pdf-v1 baseline', async () => {
    const r = rig({});
    await run(r);
    expect(r.writes.map((w) => `${w.extractor}@${w.version}`)).toEqual([
      `pptx-v1@${PPTX_READER_VERSION}`,
      `pdf-v1@${PDF_V1_VERSION}`,
    ]);
    expect(r.writes[0]?.pages.map((p) => [p.pageNo, p.text])).toEqual([
      [1, 'one'],
      [2, 'two'],
    ]);
    expect(r.writes[1]?.pages.map((p) => [p.pageNo, p.text, p.flags.picture])).toEqual([
      [1, 'pdf 1', false],
      [2, 'pdf 2', true],
    ]);
  });

  it('records sha256 of the bytes each extractor read', async () => {
    const original = tinyPptx([slide('a'), slide('b')]);
    const r = rig({ original });
    await run(r);
    expect(r.writes[0]?.sourceHash).toBe(sha(original));
    expect(r.writes[1]?.sourceHash).toBe(sha(PDF));
  });

  it('skips on a slide/page count mismatch without writing any PPTX text', async () => {
    const r = rig({ doc: baseDoc({ pageCount: 3 }) });
    const err = await run(r).catch((e) => e);
    expect(err).toBeInstanceOf(ExtractionSkipped);
    expect(err.message).toBe('slide_count_mismatch: visible 2, PDF pages 3');
    expect(r.writes.map((w) => w.extractor)).not.toContain('pptx-v1');
    expect(r.openPdf).not.toHaveBeenCalled();
  });

  it('skips an unreadable deck as pptx_unreadable with the code', async () => {
    const r = rig({ original: new Uint8Array([9, 9, 9, 9]) });
    await expect(run(r)).rejects.toMatchObject({ reason: 'pptx_unreadable', detail: 'not_zip' });
    const big = rig({
      original: tinyPptx([slide('x'.repeat(400)), slide('y')]),
      deps: {
        zipLimits: {
          maxEntryBytes: 200,
          maxTotalBytes: 1 << 20,
          maxEntries: 100,
          maxRatio: 200,
          ratioMinBytes: 1 << 20,
        },
      },
    });
    await expect(run(big)).rejects.toMatchObject({ reason: 'pptx_unreadable', detail: 'zip_limits' });
    expect(big.writes.map((w) => w.extractor)).not.toContain('pptx-v1');
  });

  it('skips when the original is missing, and retries (plain error) on other read failures', async () => {
    const enoent = Object.assign(new Error('gone'), { code: 'ENOENT' });
    await expect(run(rig({ original: enoent }))).rejects.toMatchObject({ reason: 'original_missing' });
    const eio = Object.assign(new Error('disk'), { code: 'EIO' });
    const err = await run(rig({ original: eio })).catch((e) => e);
    expect(err).toBe(eio);
    expect(err).not.toBeInstanceOf(PermanentJobError);
  });

  it('skips a missing document and a document with nothing to extract', async () => {
    await expect(run(rig({ doc: undefined }))).rejects.toMatchObject({ reason: 'document_gone' });
    await expect(run(rig({ doc: baseDoc({ filePath: null }) }))).rejects.toMatchObject({
      reason: 'no_pdf_rendering',
    });
    await expect(run(rig({ doc: baseDoc({ kind: 'markdown' }) }))).rejects.toMatchObject({
      reason: 'not_pdf_document',
    });
  });

  it('rejects a bad payload as permanent but not as a skip', async () => {
    const err = await run(rig({}), { documentId: 'nope' }).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentJobError);
    expect(err).not.toBeInstanceOf(ExtractionSkipped);
  });

  it('does nothing when both sets are current, unless forced', async () => {
    const original = tinyPptx([slide('a'), slide('b')]);
    const page = (n: number): ExtractedPage => ({
      pageNo: n,
      text: '',
      flags: { math: false, picture: false, chart: false, smartArt: false, table: false },
    });
    const ext = (extractor: 'pptx-v1' | 'pdf-v1', version: number, sourceHash: string): Extraction => ({
      documentId: ID,
      extractor,
      version,
      sourceHash,
      createdAt: new Date(),
      pages: [page(1), page(2)],
    });
    const existing = {
      [`pptx-v1@${PPTX_READER_VERSION}`]: ext('pptx-v1', PPTX_READER_VERSION, sha(original)),
      [`pdf-v1@${PDF_V1_VERSION}`]: ext('pdf-v1', PDF_V1_VERSION, sha(PDF)),
    };
    const r = rig({ original, existing });
    await run(r);
    expect(r.writes).toEqual([]);
    expect(r.openPdf).not.toHaveBeenCalled();
    await run(r, { documentId: ID, force: true });
    expect(r.writes).toHaveLength(2);
    // A changed original is not current.
    const changed = rig({ original: tinyPptx([slide('c'), slide('d')]), existing });
    await run(changed);
    expect(changed.writes).toHaveLength(2);
  });

  it('re-runs the baseline when the PDF changed but the page count did not', async () => {
    const original = tinyPptx([slide('a'), slide('b')]);
    const page = (n: number): ExtractedPage => ({
      pageNo: n,
      text: '',
      flags: { math: false, picture: false, chart: false, smartArt: false, table: false },
    });
    const ext = (extractor: 'pptx-v1' | 'pdf-v1', version: number, sourceHash: string): Extraction => ({
      documentId: ID,
      extractor,
      version,
      sourceHash,
      createdAt: new Date(),
      pages: [page(1), page(2)],
    });
    const existing = {
      [`pptx-v1@${PPTX_READER_VERSION}`]: ext('pptx-v1', PPTX_READER_VERSION, sha(original)),
      [`pdf-v1@${PDF_V1_VERSION}`]: ext('pdf-v1', PDF_V1_VERSION, 'hash-of-an-older-pdf'),
    };
    const r = rig({ original, existing });
    await run(r);
    expect(r.writes.map((w) => w.extractor)).toContain('pdf-v1');
    expect(r.writes.find((w) => w.extractor === 'pdf-v1')?.sourceHash).toBe(sha(PDF));
  });

  it('stops without writing when aborted mid-run, but completes when aborted during the cooldown', async () => {
    const ac = new AbortController();
    const r = rig({ deps: { yieldNow: async () => ac.abort() } });
    await expect(run(r, { documentId: ID }, ac.signal)).rejects.toThrow();
    expect(r.writes).toEqual([]);

    const ac2 = new AbortController();
    const r2 = rig({
      deps: {
        cooldownMs: 60_000,
        cooldown: async (_ms, s) => {
          ac2.abort();
          expect(s).toBe(ac2.signal);
        },
      },
    });
    await expect(run(r2, { documentId: ID }, ac2.signal)).resolves.toBeUndefined();
    expect(r2.writes).toHaveLength(2);
  });

  it('skips as time_budget when over the run budget', async () => {
    let t = 0;
    const r = rig({ deps: { now: () => (t += 400_000), maxRunMs: 600_000 } });
    await expect(run(r)).rejects.toMatchObject({ reason: 'time_budget' });
    expect(r.writes).toEqual([]);
  });

  it('replaces lone surrogates in slide text and title', async () => {
    const lone = String.fromCharCode(0xd800);
    const titled = { shapes: [sp([para(`t${lone}t`)], { ph: { type: 'title' } }), sp([para(`a${lone}b`)])] };
    const r = rig({ original: tinyPptx([titled, slide('ok')]) });
    await run(r);
    const first = r.writes[0]?.pages[0];
    for (const s of [first?.text ?? '', first?.title ?? '']) {
      expect(s).not.toBe('');
      expect(Array.from(s).map((c) => c.codePointAt(0))).toContain(0xfffd);
      expect(s.includes(lone)).toBe(false);
    }
  });

  it('skips the baseline for an oversize PDF', async () => {
    const r = rig({ doc: baseDoc({ fileSize: 5000 }) });
    await run(r);
    expect(r.writes.map((w) => w.extractor)).toEqual(['pptx-v1']);
    expect(r.openPdf).not.toHaveBeenCalled();
  });

  it('keeps pptx-v1 when the baseline fails, and logs only the error name', async () => {
    const r = rig({ analyzer: new TypeError('secret detail') });
    await run(r);
    expect(r.writes.map((w) => w.extractor)).toEqual(['pptx-v1']);
    expect(r.log).toHaveBeenCalledWith('[extract] pdf-v1 baseline failed (TypeError)');
  });

  it('falls through when the PDF is unreadable in the stale check, and reads the PDF again in phase 2', async () => {
    const original = tinyPptx([slide('a'), slide('b')]);
    const page = (n: number): ExtractedPage => ({
      pageNo: n,
      text: '',
      flags: { math: false, picture: false, chart: false, smartArt: false, table: false },
    });
    const ext = (extractor: 'pptx-v1' | 'pdf-v1', version: number, sourceHash: string): Extraction => ({
      documentId: ID,
      extractor,
      version,
      sourceHash,
      createdAt: new Date(),
      pages: [page(1), page(2)],
    });
    const existing = {
      [`pptx-v1@${PPTX_READER_VERSION}`]: ext('pptx-v1', PPTX_READER_VERSION, sha(original)),
      [`pdf-v1@${PDF_V1_VERSION}`]: ext('pdf-v1', PDF_V1_VERSION, sha(PDF)),
    };
    const reads: string[] = [];
    let pdfReads = 0;
    const r = rig({
      original,
      existing,
      deps: {
        readFile: async (rel) => {
          reads.push(rel);
          if (rel.includes('original')) return original;
          pdfReads += 1;
          if (pdfReads === 1) throw Object.assign(new Error('denied'), { code: 'EACCES' });
          return PDF;
        },
      },
    });
    await expect(run(r)).resolves.toBeUndefined();
    expect(reads).toEqual(['p/d.original.pptx', 'p/d.pdf', 'p/d.pdf']);
    expect(r.writes.map((w) => w.extractor)).toEqual(['pptx-v1', 'pdf-v1']);

    // Unreadable in both places: pptx-v1 is still written and the baseline failure is logged.
    const gone = rig({
      original,
      existing,
      deps: {
        readFile: async (rel) => {
          if (rel.includes('original')) return original;
          throw Object.assign(new Error('denied'), { code: 'EACCES' });
        },
      },
    });
    await expect(run(gone)).resolves.toBeUndefined();
    expect(gone.writes.map((w) => w.extractor)).toEqual(['pptx-v1']);
    expect(gone.log).toHaveBeenCalledWith('[extract] pdf-v1 baseline failed (Error)');
  });

  describe('pdf-v2 fallback (a deck pptx-v1 cannot read)', () => {
    const enoent = () => Object.assign(new Error('gone'), { code: 'ENOENT' });
    const oneSlide = () => tinyPptx([slide('only')]);
    const fallbackSets = [`pdf-v2@${PDF_V2_VERSION}`, `pdf-v1@${PDF_V1_VERSION}`];

    it.each([
      ['slide_count_mismatch', 'visible 1, PDF pages 2', oneSlide],
      ['pptx_unreadable', 'not_zip', () => new Uint8Array([9, 9, 9, 9])],
      ['original_missing', '', enoent],
    ])('writes pdf-v2 and pdf-v1 from the PDF and still ends with %s', async (reason, detail, original) => {
      const r = rig({ original: original() });
      await expect(run(r)).rejects.toMatchObject({ name: 'ExtractionSkipped', reason, detail });
      expect(r.writes.map((w) => `${w.extractor}@${w.version}`)).toEqual(fallbackSets);
      expect(r.writes.map((w) => w.sourceHash)).toEqual([sha(PDF), sha(PDF)]);
      expect(r.writes[0]?.pages.map((p) => p.text)).toEqual(['v2 1', 'v2 2']);
    });

    it('writes nothing when both sets are already current for this PDF', async () => {
      const page = (n: number): ExtractedPage => ({
        pageNo: n,
        text: '',
        flags: { math: false, picture: false, chart: false, smartArt: false, table: false },
      });
      const ext = (extractor: 'pdf-v2' | 'pdf-v1', version: number): Extraction => ({
        documentId: ID,
        extractor,
        version,
        sourceHash: sha(PDF),
        createdAt: new Date(),
        pages: [page(1), page(2)],
      });
      const r = rig({
        original: oneSlide(),
        existing: {
          [`pdf-v2@${PDF_V2_VERSION}`]: ext('pdf-v2', PDF_V2_VERSION),
          [`pdf-v1@${PDF_V1_VERSION}`]: ext('pdf-v1', PDF_V1_VERSION),
        },
      });
      await expect(run(r)).rejects.toMatchObject({ reason: 'slide_count_mismatch' });
      expect(r.writes).toEqual([]);
      expect(r.openPdfV2).not.toHaveBeenCalled();
    });

    it('ends with the original skip when the fallback fails, logging only why', async () => {
      const big = rig({ original: oneSlide(), doc: baseDoc({ fileSize: 5000 }) });
      await expect(run(big)).rejects.toMatchObject({ reason: 'slide_count_mismatch' });
      expect(big.writes).toEqual([]);
      expect(big.log).toHaveBeenCalledWith('[extract] pdf-v2 fallback failed (pdf_too_large)');

      const broken = rig({ original: oneSlide(), source: new TypeError('secret detail') });
      await expect(run(broken)).rejects.toMatchObject({ reason: 'slide_count_mismatch' });
      expect(broken.writes).toEqual([]);
      expect(broken.log).toHaveBeenCalledWith('[extract] pdf-v2 fallback failed (TypeError)');
    });

    it('stops with the abort, not the skip, when aborted during the fallback', async () => {
      const ac = new AbortController();
      const r = rig({ original: oneSlide(), deps: { yieldNow: async () => ac.abort() } });
      const err = await run(r, { documentId: ID }, ac.signal).catch((e) => e);
      expect(err).toBe(ac.signal.reason);
      expect(r.writes).toEqual([]);
    });

    it('does not fall back when pptx-v1 runs out of time, or reads the deck', async () => {
      let t = 0;
      const slow = rig({ deps: { now: () => (t += 400_000), maxRunMs: 600_000 } });
      await expect(run(slow)).rejects.toMatchObject({ reason: 'time_budget' });
      expect(slow.openPdfV2).not.toHaveBeenCalled();

      const fine = rig({});
      await run(fine);
      expect(fine.openPdfV2).not.toHaveBeenCalled();
    });
  });

  describe('pdf-v2 (a deck without a PPTX original)', () => {
    const v2Doc = (over: Partial<ExtractDoc> = {}) => baseDoc({ originalPath: null, ...over });
    const page = (n: number): ExtractedPage => ({
      pageNo: n,
      text: '',
      flags: { math: false, picture: false, chart: false, smartArt: false, table: false },
    });
    const ext = (extractor: 'pdf-v2' | 'pdf-v1', version: number, sourceHash: string): Extraction => ({
      documentId: ID,
      extractor,
      version,
      sourceHash,
      createdAt: new Date(),
      pages: [page(1), page(2)],
    });
    const current = {
      [`pdf-v2@${PDF_V2_VERSION}`]: ext('pdf-v2', PDF_V2_VERSION, sha(PDF)),
      [`pdf-v1@${PDF_V1_VERSION}`]: ext('pdf-v1', PDF_V1_VERSION, sha(PDF)),
    };

    it('writes pdf-v2 and the pdf-v1 baseline, both with the sha256 of the PDF', async () => {
      const r = rig({ doc: v2Doc() });
      await run(r);
      expect(r.writes.map((w) => `${w.extractor}@${w.version}`)).toEqual([
        `pdf-v2@${PDF_V2_VERSION}`,
        `pdf-v1@${PDF_V1_VERSION}`,
      ]);
      expect(r.writes.map((w) => w.sourceHash)).toEqual([sha(PDF), sha(PDF)]);
      expect(r.writes[0]?.pages.map((p) => [p.pageNo, p.text, p.flags.math, p.flags.picture])).toEqual([
        [1, 'v2 1', true, false],
        [2, 'v2 2', false, false],
      ]);
      expect(r.writes[1]?.pages.map((p) => [p.pageNo, p.text, p.flags.picture])).toEqual([
        [1, 'pdf 1', false],
        [2, 'pdf 2', true],
      ]);
      expect(r.openPdf).not.toHaveBeenCalled();
    });

    it('does nothing when both sets are current, unless forced, and reruns for a changed PDF', async () => {
      const r = rig({ doc: v2Doc(), existing: current });
      await run(r);
      expect(r.writes).toEqual([]);
      expect(r.openPdfV2).not.toHaveBeenCalled();
      await run(r, { documentId: ID, force: true });
      expect(r.writes).toHaveLength(2);
      const stale = rig({
        doc: v2Doc(),
        existing: { ...current, [`pdf-v1@${PDF_V1_VERSION}`]: ext('pdf-v1', PDF_V1_VERSION, 'older') },
      });
      await run(stale);
      expect(stale.writes).toHaveLength(2);
    });

    it('skips a PDF over the size limit as pdf_too_large', async () => {
      const r = rig({ doc: v2Doc({ fileSize: 5 * 1048576 }), deps: { maxPdfBytes: 1048576 } });
      await expect(run(r)).rejects.toMatchObject({ reason: 'pdf_too_large', detail: '5 MiB' });
      expect(r.writes).toEqual([]);
    });

    it('skips a PDF whose bytes exceed the limit even when the recorded size is null or small', async () => {
      const r = rig({
        doc: v2Doc({ fileSize: null }),
        deps: { maxPdfBytes: 2, readFile: async () => new Uint8Array(3 * 1048576) },
      });
      await expect(run(r)).rejects.toMatchObject({ reason: 'pdf_too_large', detail: '3 MiB' });
      expect(r.writes).toEqual([]);
      expect(r.openPdfV2).not.toHaveBeenCalled();
    });

    it('skips as no_pdf_rendering when the PDF file is missing, and retries on other read failures', async () => {
      const enoent = Object.assign(new Error('gone'), { code: 'ENOENT' });
      const r = rig({
        doc: v2Doc(),
        deps: {
          readFile: async () => {
            throw enoent;
          },
        },
      });
      await expect(run(r)).rejects.toMatchObject({ reason: 'no_pdf_rendering' });
      const eio = Object.assign(new Error('disk'), { code: 'EIO' });
      const bad = rig({
        doc: v2Doc(),
        deps: {
          readFile: async () => {
            throw eio;
          },
        },
      });
      const err = await run(bad).catch((e) => e);
      expect(err).toBe(eio);
      expect(err).not.toBeInstanceOf(PermanentJobError);
    });

    it('rethrows a reader failure so the job retries, writes nothing, and still closes the reader', async () => {
      const boom = new TypeError('pdf.js');
      const close = vi.fn(async () => {});
      const r = rig({
        doc: v2Doc(),
        source: {
          pageCount: 2,
          page: async (n) => {
            if (n === 2) throw boom;
            return { baseline: { text: 'a', figure: false, math: false }, page: pageInput(1) };
          },
          close,
        },
      });
      const err = await run(r).catch((e) => e);
      expect(err).toBe(boom);
      expect(err).not.toBeInstanceOf(PermanentJobError);
      expect(r.writes).toEqual([]);
      expect(close).toHaveBeenCalled();
      const open = rig({ doc: v2Doc(), source: boom });
      await expect(run(open)).rejects.toBe(boom);
    });

    it('stops without writing when aborted mid-pages, and completes when aborted during the cooldown', async () => {
      const ac = new AbortController();
      const r = rig({ doc: v2Doc(), deps: { yieldNow: async () => ac.abort() } });
      await expect(run(r, { documentId: ID }, ac.signal)).rejects.toThrow();
      expect(r.writes).toEqual([]);
      const ac2 = new AbortController();
      const r2 = rig({
        doc: v2Doc(),
        deps: {
          cooldownMs: 60_000,
          cooldown: async () => ac2.abort(),
        },
      });
      await expect(run(r2, { documentId: ID }, ac2.signal)).resolves.toBeUndefined();
      expect(r2.writes).toHaveLength(2);
    });

    it('skips as time_budget when over the run budget', async () => {
      let t = 0;
      const r = rig({ doc: v2Doc(), deps: { now: () => (t += 400_000), maxRunMs: 600_000 } });
      await expect(run(r)).rejects.toMatchObject({ reason: 'time_budget' });
      expect(r.writes).toEqual([]);
    });

    it('replaces lone surrogates in both the pdf-v2 and the baseline text', async () => {
      const lone = String.fromCharCode(0xd800);
      const r = rig({
        doc: v2Doc(),
        source: {
          pageCount: 1,
          page: async () => ({
            baseline: { text: `a${lone}b`, figure: false, math: false },
            page: { ...pageInput(1), text: `c${lone}d`, lines: undefined },
          }),
          close: async () => {},
        },
      });
      await run(r);
      for (const w of r.writes) {
        const text = w.pages[0]?.text ?? '';
        expect(Array.from(text).map((c) => c.codePointAt(0))).toContain(0xfffd);
        expect(text.includes(lone)).toBe(false);
      }
    });

    it('applies the cross-page passes (a running footer is stripped)', async () => {
      const pages = Array.from({ length: 4 }, (_, i) => ({
        ...pageInput(i + 1),
        text: '',
        lines: [
          { text: `Body ${i + 1}`, y: 600, x0: 72, x1: 120, fs: 10 },
          { text: String(i + 1), y: 20, x0: 72, x1: 80, fs: 10 },
        ],
      }));
      const r = rig({
        doc: v2Doc({ pageCount: 4 }),
        source: {
          pageCount: 4,
          page: async (n) => ({
            baseline: { text: `pdf ${n}`, figure: false, math: false },
            page: pages[n - 1] as (typeof pages)[number],
          }),
          close: async () => {},
        },
      });
      await run(r);
      expect(r.writes[0]?.pages.map((p) => p.text)).toEqual(['Body 1', 'Body 2', 'Body 3', 'Body 4']);
    });
  });
});

describe('extract job: a PDF replaced while it runs', () => {
  const stale = () => true;
  const pdfOnly = () => baseDoc({ originalPath: null });
  const deck = () => tinyPptx([slide('a'), slide('b')]);
  const written = (r: Rig) => r.commits.filter((c) => c.sets.length > 0);
  const changed = async (r: Rig) => {
    const err = await run(r).catch((e) => e);
    expect(err).toBeInstanceOf(SourceChanged);
    // Retried with a backoff, so the job stays live and the next run reads the new PDF.
    expect(err).not.toBeInstanceOf(PermanentJobError);
    expect(r.writes).toEqual([]);
  };

  it('hands pdf-v2 and its baseline over in one write, with the hash of the PDF they were read from', async () => {
    const r = rig({ doc: pdfOnly() });
    await run(r);
    expect(written(r)).toEqual([
      { sets: ['pdf-v2', 'pdf-v1'], expected: { pdfHash: sha(PDF), pdfSize: PDF.byteLength } },
    ]);
  });

  it('writes nothing and asks to be retried when pdf-v2 read a replaced PDF', async () => {
    const onExtracted = vi.fn();
    await changed(rig({ doc: pdfOnly(), stale, deps: { onExtracted } }));
    expect(onExtracted).not.toHaveBeenCalled();
  });

  it('hands pptx-v1 and its baseline over in one write, expecting the PDF whenever it was read', async () => {
    const both = rig({ original: deck() });
    await run(both);
    expect(written(both)).toEqual([
      { sets: ['pptx-v1', 'pdf-v1'], expected: { pdfHash: sha(PDF), pdfSize: PDF.byteLength } },
    ]);

    const big = rig({ original: deck(), doc: baseDoc({ fileSize: 5000 }) });
    await run(big);
    expect(written(big)).toEqual([{ sets: ['pptx-v1'], expected: {} }]);

    const broken = rig({ original: deck(), analyzer: new TypeError('pdf.js') });
    await run(broken);
    expect(written(broken)).toEqual([
      { sets: ['pptx-v1'], expected: { pdfHash: sha(PDF), pdfSize: PDF.byteLength } },
    ]);

    const unreadable = rig({
      original: deck(),
      deps: {
        readFile: async (rel) => {
          if (rel.includes('original')) return deck();
          throw Object.assign(new Error('denied'), { code: 'EACCES' });
        },
      },
    });
    await run(unreadable);
    expect(written(unreadable)).toEqual([{ sets: ['pptx-v1'], expected: {} }]);
  });

  it('writes nothing and asks to be retried when the pptx-v1 sets are out of date', async () => {
    const onExtracted = vi.fn();
    await changed(rig({ original: deck(), stale, deps: { onExtracted } }));
    expect(onExtracted).not.toHaveBeenCalled();
  });

  it('ends the pdf-v2 fallback with the retry, not with the skip that would end the job', async () => {
    const r = rig({ original: tinyPptx([slide('only')]), stale });
    await changed(r);
    expect(written(r)).toHaveLength(1);
    expect(r.log).not.toHaveBeenCalledWith(expect.stringContaining('pdf-v2 fallback failed'));
  });

  it('stops with the abort, without asking to write, when aborted after the pages are read', async () => {
    for (const doc of [pdfOnly(), baseDoc()]) {
      const ac = new AbortController();
      const close = async () => ac.abort();
      const r = rig({
        doc,
        stale,
        source: { pageCount: 0, page: async () => Promise.reject(new Error('no page')), close },
        analyzer: { pageCount: 0, page: async () => Promise.reject(new Error('no page')), close },
      });
      const err = await run(r, { documentId: ID }, ac.signal).catch((e) => e);
      expect(err).toBe(ac.signal.reason);
      expect(r.commits).toEqual([]);
    }
  });
});

describe('extract job: the check after the cooldown', () => {
  const docs = [
    ['pdf-v2', baseDoc({ originalPath: null })],
    ['pptx-v1', baseDoc()],
  ] as const;

  it.each(docs)('asks again after the cooldown, writing nothing more (%s)', async (_name, doc) => {
    let commitsAtCooldown = -1;
    const r = rig({
      doc,
      deps: {
        cooldown: async () => {
          commitsAtCooldown = r.commits.length;
        },
      },
    });
    await run(r);
    expect(commitsAtCooldown).toBe(1);
    expect(r.commits).toHaveLength(2);
    const present = r.writes.map(({ extractor, version }) => ({ extractor, version }));
    expect(present).toHaveLength(2);
    expect(r.commits[1]).toEqual({ sets: [], expected: { ...r.commits[0]?.expected, present } });
  });

  it('does not expect rows of a set with no pages: writing it stored nothing', async () => {
    const r = rig({
      doc: baseDoc({ originalPath: null }),
      source: { pageCount: 0, page: async () => Promise.reject(new Error('no page')), close: async () => {} },
    });
    await run(r);
    expect(r.commits[1]?.expected.present).toEqual([]);
  });

  it.each(docs)('asks to be retried when the PDF was replaced after the write (%s)', async (_name, doc) => {
    const onExtracted = vi.fn();
    const r = rig({ doc, stale: () => r.commits.length > 1, deps: { onExtracted } });
    await expect(run(r)).rejects.toThrow(SourceChanged);
    expect(r.writes).toHaveLength(2);
    expect(onExtracted).toHaveBeenCalledTimes(1);
  });

  it('keeps the retry over the skip when the replacement follows the fallback write', async () => {
    const r = rig({ original: tinyPptx([slide('only')]), stale: () => r.commits.length > 1 });
    await expect(run(r)).rejects.toThrow(SourceChanged);
    expect(r.writes).toHaveLength(2);
    expect(r.log).not.toHaveBeenCalledWith(expect.stringContaining('pdf-v2 fallback failed'));
  });

  it.each(docs)('completes without asking when stopped during the cooldown (%s)', async (_name, doc) => {
    const ac = new AbortController();
    const r = rig({
      doc,
      stale: () => r.commits.length > 1,
      deps: { cooldown: async () => ac.abort() },
    });
    await expect(run(r, { documentId: ID }, ac.signal)).resolves.toBeUndefined();
    expect(r.commits).toHaveLength(1);
  });

  it('does not ask when the rows were already current and nothing was written', async () => {
    const have = { sourceHash: sha(PDF), pages: [{}, {}] } as unknown as Extraction;
    const r = rig({
      doc: baseDoc({ originalPath: null }),
      existing: {
        [`pdf-v2@${PDF_V2_VERSION}`]: have,
        [`pdf-v1@${PDF_V1_VERSION}`]: have,
      },
    });
    await run(r);
    expect(r.commits).toEqual([]);
  });
});

describe('extract job: the check before a skip', () => {
  const pdfOnly = () => baseDoc({ originalPath: null });
  // Each run ends in a skip; `pdfHash` says whether it had read the PDF by then.
  const skips: [string, string, boolean, () => Parameters<typeof rig>[0]][] = [
    [
      'over the run budget (pdf-v2)',
      'time_budget',
      true,
      () => {
        let t = 0;
        return { doc: pdfOnly(), deps: { now: () => (t += 400_000), maxRunMs: 600_000 } };
      },
    ],
    [
      'over the run budget (pptx-v1)',
      'time_budget',
      false,
      () => {
        let t = 0;
        return { deps: { now: () => (t += 400_000), maxRunMs: 600_000 } };
      },
    ],
    [
      'a slide count mismatch after the fallback',
      'slide_count_mismatch',
      true,
      () => ({ original: tinyPptx([slide('only')]) }),
    ],
    [
      'a failed fallback',
      'slide_count_mismatch',
      true,
      () => ({ original: tinyPptx([slide('only')]), source: new TypeError('pdf.js') }),
    ],
    [
      'a PDF recorded as too large',
      'pdf_too_large',
      false,
      () => ({ doc: baseDoc({ originalPath: null, fileSize: 5000 }) }),
    ],
    [
      'a document that is not a PDF',
      'not_pdf_document',
      false,
      () => ({ doc: baseDoc({ kind: 'markdown' }) }),
    ],
  ];

  it.each(skips)('ends with the skip while the source is unchanged (%s)', async (_n, reason, read, opts) => {
    const r = rig(opts());
    await expect(run(r)).rejects.toMatchObject({ reason });
    expect(r.commits.at(-1)).toEqual({
      sets: [],
      expected: read ? { pdfHash: sha(PDF), pdfSize: PDF.byteLength } : {},
    });
  });

  it.each(skips)('asks to be retried when the source changed (%s)', async (_n, _reason, _read, opts) => {
    // The writes of the run go through; only the last check finds the change.
    const r = rig(opts());
    r.deps.writeIfCurrent = async (_doc, sets) => sets.length > 0;
    const err = await run(r).catch((e) => e);
    expect(err).toBeInstanceOf(SourceChanged);
    expect(err).not.toBeInstanceOf(PermanentJobError);
  });

  it('expects the size of a PDF too large to hash', async () => {
    const big = new Uint8Array(3000);
    const r = rig({ doc: pdfOnly(), deps: { readFile: async () => big } });
    await expect(run(r)).rejects.toMatchObject({ reason: 'pdf_too_large' });
    expect(r.commits).toEqual([{ sets: [], expected: { pdfSize: 3000 } }]);
  });

  it('does not ask for a document that is gone', async () => {
    const r = rig({ doc: undefined, stale: () => true });
    await expect(run(r)).rejects.toMatchObject({ reason: 'document_gone' });
    expect(r.commits).toEqual([]);
  });

  it('keeps the skip, without asking, when stopped', async () => {
    const ac = new AbortController();
    const r = rig({ doc: baseDoc({ kind: 'markdown' }), stale: () => true });
    ac.abort();
    await expect(run(r, { documentId: ID }, ac.signal)).rejects.toMatchObject({ reason: 'not_pdf_document' });
    expect(r.commits).toEqual([]);
  });
});

describe('extract job after-write hook', () => {
  it('is called once, after the rows are written, with who asked for the extraction', async () => {
    for (const doc of [baseDoc(), baseDoc({ originalPath: null })]) {
      const calls: unknown[][] = [];
      let written = 0;
      const r = rig({ doc });
      r.deps.onExtracted = async (documentId, requestedBy) => {
        written = r.writes.length;
        calls.push([documentId, requestedBy]);
      };
      await run(r, { documentId: ID, requestedBy: 'user-a' });
      expect(calls).toEqual([[ID, 'user-a']]);
      expect(written).toBe(2);
    }
  });

  it('is not called when nothing was written', async () => {
    const onExtracted = vi.fn();
    const have = (extractor: string) =>
      ({ extractor, sourceHash: sha(PDF), pages: [{}, {}] }) as unknown as Extraction;
    const current = rig({
      doc: baseDoc({ originalPath: null }),
      existing: {
        [`pdf-v2@${PDF_V2_VERSION}`]: have('pdf-v2'),
        [`pdf-v1@${PDF_V1_VERSION}`]: have('pdf-v1'),
      },
      deps: { onExtracted },
    });
    await run(current);
    await expect(run(rig({ doc: undefined, deps: { onExtracted } }))).rejects.toThrow(ExtractionSkipped);
    expect(onExtracted).not.toHaveBeenCalled();
  });

  it('is called for a deck over the PDF limit whose rows are current: its page rows may be newer', async () => {
    // A new rendering of the deck puts the upload text back in document_pages while the pptx-v1 rows stay current.
    const onExtracted = vi.fn();
    const original = tinyPptx([slide('one'), slide('two')]);
    const r = rig({
      doc: baseDoc({ fileSize: 2000 }),
      original,
      existing: {
        [`pptx-v1@${PPTX_READER_VERSION}`]: {
          extractor: 'pptx-v1',
          sourceHash: sha(original),
          pages: [{}, {}],
        } as unknown as Extraction,
      },
      deps: { onExtracted },
    });
    await run(r, { documentId: ID, requestedBy: 'user-a' });
    expect(r.writes).toEqual([]);
    expect(onExtracted.mock.calls).toEqual([[ID, 'user-a']]);
  });

  it('is called for the rows the pdf-v2 fallback writes, before the job ends with the skip', async () => {
    const onExtracted = vi.fn();
    const r = rig({ original: new Uint8Array([9, 9, 9, 9]), deps: { onExtracted } });
    await expect(run(r)).rejects.toMatchObject({ reason: 'pptx_unreadable' });
    expect(r.writes.map((w) => w.extractor)).toEqual(['pdf-v2', 'pdf-v1']);
    expect(onExtracted.mock.calls).toEqual([[ID, 'system']]);
  });

  it('never fails the job when it fails, and logs only the error name', async () => {
    const r = rig({
      deps: {
        onExtracted: async () => {
          throw new TypeError('secret detail');
        },
      },
    });
    await run(r);
    expect(r.writes).toHaveLength(2);
    expect(r.log.mock.calls.join(' ')).toContain('TypeError');
    expect(r.log.mock.calls.join(' ')).not.toContain('secret detail');
  });
});

function pageInput(pageNo: number) {
  return {
    pageNo,
    width: 595,
    height: 842,
    text: `v2 ${pageNo}`,
    math: false,
    unmapped: 0,
    placements: [],
  };
}
