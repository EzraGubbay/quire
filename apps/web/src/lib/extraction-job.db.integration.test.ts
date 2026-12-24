// @vitest-environment node
// The extract job end to end against a real, migrated Postgres and a temp file store: attachPdf queues one job, the
// worker runs the real handler, and page_extractions fills while document_pages stays as it was. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// The worker claims the oldest due job of a registered type, and other test files in the same run enqueue `extract`
// jobs too. So each tick here moves only this test's own job to a run-unique type and registers the handler under
// that type: the real handler, the real worker and its dead/last_error path are exercised, and no other file's job
// is ever claimed. Every test also runs in a rolled-back transaction, so nothing it queues is visible to another
// worker before that retype, and nothing is left behind.
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ExtractDeps } from '@/core/extraction/job';
import { db, getSql } from '@/db/client';
import { documentPages, documents, jobs, pageExtractions, projects } from '@/db/schema';
import { tinyPdf } from '@/lib/testing/tiny-pdf';
import { para, sp, tinyPptx } from '@/lib/testing/tiny-pptx';

vi.mock('next/server', () => ({ after: vi.fn() }));
// Each test runs inside a transaction that is rolled back (see `inTx`): `db` routes to it while it is open, so the
// extract jobs a test queues are never committed and no job worker on the same database (another test file's, or a
// dev server's) can claim them mid-test.
const scope = vi.hoisted(() => ({ tx: undefined as object | undefined }));
vi.mock('@/db/client', async (orig) => {
  const real = await orig<typeof import('@/db/client')>();
  const routed = new Proxy({} as typeof real.db, {
    get(_t, prop) {
      const target = (scope.tx ?? real.db) as unknown as Record<string | symbol, unknown>;
      const v = target[prop];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return { ...real, db: routed };
});

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];
class Rollback extends Error {}
/** Run `fn` with `db` routed to a transaction that is always rolled back (an assertion failure still propagates). */
async function inTx(fn: () => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      scope.tx = tx;
      try {
        await fn();
      } finally {
        scope.tx = undefined;
      }
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
let tmp = '';
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const slide = (text: string, show = true) => ({ shapes: [sp([para(text)])], show });
const pdfOf = (n: number) =>
  tinyPdf(
    Array.from({ length: n }, (_, i) => ({
      runs: [{ font: 'F1', size: 12, x: 72, y: 700, glyphs: `pdf page ${i + 1}` }],
    })),
  );

describe.skipIf(!run)('extract job (integration)', () => {
  beforeAll(async () => {
    tmp = await mkdtemp(path.join(os.tmpdir(), 'quire-extract-it-'));
    process.env.FILES_DIR = tmp;
  });
  afterAll(async () => {
    await rm(tmp, { recursive: true, force: true });
    if (projectIds.length > 0) {
      const docs = await db
        .select({ id: documents.id })
        .from(documents)
        .where(inArray(documents.projectId, projectIds));
      const ids = docs.map((d) => d.id);
      if (ids.length > 0) {
        await db
          .delete(jobs)
          .where(
            sql`${jobs.type} in ('extract', ${`extract-it-${RUN}`}) and ${jobs.payload}->>'documentId' in ${ids}`,
          );
      }
      await db.delete(projects).where(inArray(projects.id, projectIds));
    }
    await getSql().end({ timeout: 5 });
  });

  async function deck(pptx: Uint8Array, ext: 'pptx' | 'key' = 'pptx') {
    const [p] = await db
      .insert(projects)
      .values({ slug: `extract-it-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
      .returning();
    if (!p) throw new Error('no project');
    projectIds.push(p.id);
    const { storeFile } = await import('@/lib/files');
    const [d] = await db.insert(documents).values({ projectId: p.id, kind: 'pdf', title: 'it' }).returning();
    if (!d) throw new Error('no doc');
    const originalPath = await storeFile(p.id, `${d.id}.original`, ext, pptx);
    await db.update(documents).set({ originalPath }).where(eq(documents.id, d.id));
    return { projectId: p.id, docId: d.id };
  }

  async function tickOnce(docId: string, over: Partial<ExtractDeps> = {}) {
    const testType = `extract-it-${RUN}`;
    await db
      .update(jobs)
      .set({ type: testType })
      .where(
        sql`${jobs.type} in ('extract', ${`extract-it-${RUN}`}) and ${jobs.payload}->>'documentId' = ${docId}`,
      );
    const { createExtractHandler } = await import('@/core/extraction/job');
    const { jobQueue } = await import('@/core/jobs/queue');
    const { createJobWorker } = await import('@/core/jobs/worker');
    const { extractDeps } = await import('./extraction-job');
    const worker = createJobWorker({
      queue: jobQueue(db),
      paused: async () => false,
      handlers: new Map([[testType, createExtractHandler({ ...extractDeps(), cooldownMs: 0, ...over })]]),
    });
    return worker.tick();
  }
  const jobFor = async (docId: string) =>
    (
      await db
        .select()
        .from(jobs)
        .where(
          sql`${jobs.type} in ('extract', ${`extract-it-${RUN}`}) and ${jobs.payload}->>'documentId' = ${docId}`,
        )
    )[0];

  it('attachPdf queues one job and the worker fills page_extractions without touching document_pages', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const { PPTX_READER_VERSION } = await import('@/core/extraction/pptx');
      const pptx = tinyPptx([slide('alpha'), slide('hidden', false), slide('beta')]);
      const { projectId, docId } = await deck(pptx);
      await attachPdf(projectId, docId, pdfOf(2));
      const before = await db.select().from(documentPages).where(eq(documentPages.documentId, docId));
      expect(before).toHaveLength(2);

      const queued = await db
        .select()
        .from(jobs)
        .where(
          sql`${jobs.type} in ('extract', ${`extract-it-${RUN}`}) and ${jobs.payload}->>'documentId' = ${docId}`,
        );
      expect(queued).toHaveLength(1);
      expect(queued[0]?.payload).toEqual({ documentId: docId, requestedBy: 'system' });

      expect(await tickOnce(docId)).toBe('ran');
      expect((await jobFor(docId))?.status).toBe('done');

      const p = await db
        .select()
        .from(pageExtractions)
        .where(and(eq(pageExtractions.documentId, docId), eq(pageExtractions.extractor, 'pptx-v1')))
        .orderBy(pageExtractions.pageNo);
      expect(p.map((r) => [r.version, r.pageNo, r.text, r.sourceHash])).toEqual([
        [PPTX_READER_VERSION, 1, 'alpha', sha(pptx)],
        [PPTX_READER_VERSION, 2, 'beta', sha(pptx)],
      ]);
      const base = await db
        .select()
        .from(pageExtractions)
        .where(and(eq(pageExtractions.documentId, docId), eq(pageExtractions.extractor, 'pdf-v1')))
        .orderBy(pageExtractions.pageNo);
      expect(base.map((r) => r.pageNo)).toEqual([1, 2]);

      const after = await db.select().from(documentPages).where(eq(documentPages.documentId, docId));
      expect(after).toEqual(before);
    }));

  const rowsOf = async (docId: string) =>
    (
      await db
        .select()
        .from(pageExtractions)
        .where(eq(pageExtractions.documentId, docId))
        .orderBy(pageExtractions.extractor, pageExtractions.version, pageExtractions.pageNo)
    ).map((r) => `${r.extractor}@${r.version}:${r.pageNo}`);
  const twoPages = [1, 2].map((pageNo) => ({
    pageNo,
    text: `old ${pageNo}`,
    flags: { math: false, picture: false, chart: false, smartArt: false, table: false },
  }));

  it('replacing the PDF of a deck that is not a PPTX drops the rows read from the old PDF', () =>
    inTx(async () => {
      const { attachPdf, getDocument } = await import('./documents');
      const { PDF_V2_VERSION } = await import('@/core/extraction/pdf-v2');
      const { readExtraction, writeExtraction } = await import('@/core/extraction/store');
      const { pickV2Source } = await import('@/core/content/page-text');
      const deps = {
        readExtraction: (id: string, extractor: Parameters<typeof readExtraction>[2], version: number) =>
          readExtraction(db, id, extractor, version),
        log: () => {},
      };
      const { projectId, docId } = await deck(new Uint8Array([1, 2, 3]), 'key');
      await attachPdf(projectId, docId, pdfOf(2));
      await writeExtraction(db, docId, 'pdf-v2', PDF_V2_VERSION, twoPages);
      await writeExtraction(db, docId, 'pdf-v1', 1, twoPages);
      const old = await getDocument(projectId, docId);
      expect(old && (await pickV2Source(old, deps))?.extractor).toBe('pdf-v2');

      await attachPdf(projectId, docId, pdfOf(2));
      expect(await rowsOf(docId)).toEqual([]);
      const updated = await getDocument(projectId, docId);
      expect(updated && (await pickV2Source(updated, deps))).toBeUndefined();
    }));

  it('replacing the PDF of a PPTX deck keeps the rows read from the original', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const { writeExtraction } = await import('@/core/extraction/store');
      const { projectId, docId } = await deck(tinyPptx([slide('a'), slide('b')]));
      await attachPdf(projectId, docId, pdfOf(2));
      await writeExtraction(db, docId, 'pptx-v1', 5, twoPages);
      await writeExtraction(db, docId, 'pdf-v1', 1, twoPages);
      await attachPdf(projectId, docId, pdfOf(2));
      expect(await rowsOf(docId)).toEqual(['pptx-v1@5:1', 'pptx-v1@5:2']);
    }));

  it('queues a pages-sync after an extraction only while extraction.pages is v2', () =>
    inTx(async () => {
      const { setExtractionPagesMode } = await import('@/core/extraction/settings');
      const { extractDeps } = await import('./extraction-job');
      const { docId } = await deck(tinyPptx([slide('a')]));
      const queued = async () =>
        (
          await db
            .select()
            .from(jobs)
            .where(sql`${jobs.type} = 'pages-sync' and ${jobs.payload}->>'documentId' = ${docId}`)
        ).map((j) => j.payload);
      await setExtractionPagesMode(db, 'legacy', { by: 'user-a' });
      await extractDeps().onExtracted?.(docId, 'user-b');
      expect(await queued()).toEqual([]);
      await setExtractionPagesMode(db, 'v2', { by: 'user-a' });
      await extractDeps().onExtracted?.(docId, 'user-b');
      expect(await queued()).toEqual([{ documentId: docId, requestedBy: 'user-b' }]);
    }));

  it('a deck whose slide count differs from its PDF falls back to pdf-v2 and ends dead with the reason', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const { projectId, docId } = await deck(tinyPptx([slide('a'), slide('b')]));
      await attachPdf(projectId, docId, pdfOf(3));
      expect(await tickOnce(docId)).toBe('ran');
      const job = await jobFor(docId);
      expect(job?.status).toBe('dead');
      expect(job?.lastError).toBe('ExtractionSkipped: slide_count_mismatch: visible 2, PDF pages 3');
      const { PDF_V2_VERSION } = await import('@/core/extraction/pdf-v2');
      expect(await rowsOf(docId)).toEqual(
        ['pdf-v1@1', `pdf-v2@${PDF_V2_VERSION}`].flatMap((set) => [1, 2, 3].map((n) => `${set}:${n}`)),
      );
    }));

  it('a PDF-only course deck is extracted as pdf-v2 with a pdf-v1 baseline, and document_pages is untouched', () =>
    inTx(async () => {
      const { storeFile } = await import('@/lib/files');
      const { enqueueExtraction } = await import('@/core/extraction/enqueue');
      const { PDF_V2_VERSION } = await import('@/core/extraction/pdf-v2');
      const [p] = await db
        .insert(projects)
        .values({ slug: `extract-it-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
        .returning();
      if (!p) throw new Error('no project');
      projectIds.push(p.id);
      const pdf = pdfOf(3);
      const [d] = await db
        .insert(documents)
        .values({ projectId: p.id, kind: 'pdf', title: 'plain', fileSize: pdf.byteLength, pageCount: 3 })
        .returning();
      if (!d) throw new Error('no doc');
      const filePath = await storeFile(p.id, d.id, 'pdf', pdf);
      await db.update(documents).set({ filePath }).where(eq(documents.id, d.id));
      await db
        .insert(documentPages)
        .values([1, 2, 3].map((n) => ({ documentId: d.id, pageNo: n, text: `legacy ${n}` })));
      const before = await db.select().from(documentPages).where(eq(documentPages.documentId, d.id));

      const queued = await enqueueExtraction(db, { ...d, filePath });
      expect(queued).toMatchObject({ queued: true, created: true });
      expect(await tickOnce(d.id)).toBe('ran');
      expect((await jobFor(d.id))?.status).toBe('done');

      const rows = (extractor: 'pdf-v2' | 'pdf-v1') =>
        db
          .select()
          .from(pageExtractions)
          .where(and(eq(pageExtractions.documentId, d.id), eq(pageExtractions.extractor, extractor)))
          .orderBy(pageExtractions.pageNo);
      const v2 = await rows('pdf-v2');
      const v1 = await rows('pdf-v1');
      expect(v2.map((r) => [r.version, r.pageNo, r.text, r.sourceHash])).toEqual(
        [1, 2, 3].map((n) => [PDF_V2_VERSION, n, `pdf page ${n}`, sha(pdf)]),
      );
      expect(v1.map((r) => [r.version, r.pageNo, r.text, r.sourceHash])).toEqual(
        [1, 2, 3].map((n) => [1, n, `pdf page ${n}`, sha(pdf)]),
      );
      expect(await db.select().from(documentPages).where(eq(documentPages.documentId, d.id))).toEqual(before);
    }));

  it('a course PDF uploaded through createDeckDocument queues exactly one pdf-v2 job at upload', () =>
    inTx(async () => {
      const { createDeckDocument } = await import('./documents');
      const { PDF_V2_VERSION } = await import('@/core/extraction/pdf-v2');
      const [p] = await db
        .insert(projects)
        .values({ slug: `extract-it-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
        .returning();
      if (!p) throw new Error('no project');
      projectIds.push(p.id);
      const doc = await createDeckDocument(p.id, { fileName: 'lecture.pdf', data: pdfOf(2) });
      const queued = await db
        .select()
        .from(jobs)
        .where(
          sql`${jobs.type} in ('extract', ${`extract-it-${RUN}`}) and ${jobs.payload}->>'documentId' = ${doc.id}`,
        );
      expect(queued).toHaveLength(1);
      expect(queued[0]?.dedupeKey).toBe(`extract:${doc.id}:pdf-v2:${PDF_V2_VERSION}`);
      expect(queued[0]?.payload).toEqual({ documentId: doc.id, requestedBy: 'system' });
    }));

  it('replacing the PDF of a course document without an original queues its extraction again', () =>
    inTx(async () => {
      const { attachPdf, createPdfDocument, getDocument } = await import('./documents');
      const { PDF_V2_VERSION } = await import('@/core/extraction/pdf-v2');
      const [p] = await db
        .insert(projects)
        .values({ slug: `extract-it-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
        .returning();
      if (!p) throw new Error('no project');
      projectIds.push(p.id);
      const doc = await createPdfDocument(p.id, { fileName: 'lecture.pdf', data: pdfOf(2) });
      expect(await tickOnce(doc.id)).toBe('ran');
      expect((await jobFor(doc.id))?.status).toBe('done');

      const replacement = tinyPdf(
        [1, 2].map((n) => ({
          runs: [{ font: 'F1' as const, size: 12, x: 72, y: 700, glyphs: `new page ${n}` }],
        })),
      );
      await attachPdf(p.id, doc.id, replacement);

      const queued = await db
        .select()
        .from(jobs)
        .where(and(eq(jobs.status, 'queued'), sql`${jobs.payload}->>'documentId' = ${doc.id}`));
      expect(queued.map((j) => [j.type, j.dedupeKey, j.payload])).toEqual([
        [
          'extract',
          `extract:${doc.id}:pdf-v2:${PDF_V2_VERSION}`,
          { documentId: doc.id, requestedBy: 'system' },
        ],
      ]);
      expect((await getDocument(p.id, doc.id))?.contentHash).toBe(sha(replacement));
    }));

  it('a research PDF uploaded through createPdfDocument queues nothing', () =>
    inTx(async () => {
      const { createPdfDocument } = await import('./documents');
      const [p] = await db
        .insert(projects)
        .values({ slug: `extract-it-${RUN}-${projectIds.length}`, name: 'it', kind: 'research' })
        .returning();
      if (!p) throw new Error('no project');
      projectIds.push(p.id);
      const doc = await createPdfDocument(p.id, { fileName: 'paper.pdf', data: pdfOf(2) });
      expect(await jobFor(doc.id)).toBeUndefined();
    }));

  it('a PDF without an original (a paper) queues nothing', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const [p] = await db
        .insert(projects)
        .values({ slug: `extract-it-${RUN}-${projectIds.length}`, name: 'it', kind: 'research' })
        .returning();
      if (!p) throw new Error('no project');
      projectIds.push(p.id);
      const [d] = await db
        .insert(documents)
        .values({ projectId: p.id, kind: 'pdf', title: 'paper' })
        .returning();
      if (!d) throw new Error('no doc');
      await attachPdf(p.id, d.id, pdfOf(1));
      expect(await jobFor(d.id)).toBeUndefined();
    }));

  const pdfTagged = (n: number, tag: string) =>
    tinyPdf(
      Array.from({ length: n }, (_, i) => ({
        runs: [{ font: 'F1' as const, size: 12, x: 72, y: 700, glyphs: `${tag} page ${i + 1}` }],
      })),
    );
  /**
   * `attachPdf` while the job runs. `tickOnce` retyped the running job, so the replacement's enqueue creates a second
   * job; in production it dedupes onto the running one, which the delete reproduces.
   */
  async function replace(projectId: string, docId: string, pdf: Uint8Array): Promise<void> {
    const { attachPdf } = await import('./documents');
    await attachPdf(projectId, docId, pdf);
    await db.delete(jobs).where(sql`${jobs.type} = 'extract' and ${jobs.payload}->>'documentId' = ${docId}`);
  }
  /** A `readFile` that replaces the PDF right after the run has first read it. */
  async function replaceOnRead(
    projectId: string,
    docId: string,
    pdf: Uint8Array,
  ): Promise<Pick<ExtractDeps, 'readFile'>> {
    const { extractDeps } = await import('./extraction-job');
    const { readFile } = extractDeps();
    let replaced = false;
    return {
      readFile: async (rel) => {
        const bytes = await readFile(rel);
        if (!replaced && rel.endsWith('.pdf')) {
          replaced = true;
          await replace(projectId, docId, pdf);
        }
        return bytes;
      },
    };
  }
  /** Bring the failed job's backoff to an end (`now()` is the start of the test's transaction) and run it. */
  async function retry(docId: string) {
    await db.update(jobs).set({ runAfter: sql`now()` }).where(sql`${jobs.payload}->>'documentId' = ${docId}`);
    expect(await tickOnce(docId)).toBe('ran');
    return jobFor(docId);
  }
  const expectRetrying = async (docId: string) => {
    const job = await jobFor(docId);
    expect([job?.status, job?.lastError]).toEqual(['failed', expect.stringMatching(/^SourceChanged: /)]);
    expect(await rowsOf(docId)).toEqual([]);
  };
  /** One line per set: the extractor, the hash it was read from and its page texts. */
  const setsOf = async (docId: string) => {
    const rows = await db
      .select()
      .from(pageExtractions)
      .where(eq(pageExtractions.documentId, docId))
      .orderBy(pageExtractions.extractor, pageExtractions.pageNo);
    return [...new Set(rows.map((r) => r.extractor))].map((extractor) => {
      const set = rows.filter((r) => r.extractor === extractor);
      return [extractor, set[0]?.sourceHash, set.map((r) => r.text)];
    });
  };
  const texts = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `${tag} page ${i + 1}`);
  const fromPdf = (pdf: Uint8Array, tag: string, n: number) =>
    ['pdf-v1', 'pdf-v2'].map((extractor) => [extractor, sha(pdf), texts(tag, n)]);

  it('a PDF replaced while the pdf-v2 fallback reads it: nothing is written, and the retry reads the new one', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const { setExtractionPagesMode } = await import('@/core/extraction/settings');
      await setExtractionPagesMode(db, 'v2', { by: 'user-a' });
      const { projectId, docId } = await deck(tinyPptx([slide('a'), slide('b')]));
      await attachPdf(projectId, docId, pdfTagged(3, 'old'));
      const pagesSyncs = async () =>
        (
          await db
            .select()
            .from(jobs)
            .where(sql`${jobs.type} = 'pages-sync' and ${jobs.payload}->>'documentId' = ${docId}`)
        ).length;
      const next = pdfTagged(3, 'new');

      expect(await tickOnce(docId, await replaceOnRead(projectId, docId, next))).toBe('ran');
      await expectRetrying(docId);
      expect(await pagesSyncs()).toBe(0);

      const job = await retry(docId);
      expect([job?.status, job?.lastError]).toEqual([
        'dead',
        'ExtractionSkipped: slide_count_mismatch: visible 2, PDF pages 3',
      ]);
      expect(await setsOf(docId)).toEqual(fromPdf(next, 'new', 3));
      expect(await pagesSyncs()).toBe(1);
    }));

  it('a PDF-only deck replaced while it is read is extracted again from the new PDF', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const { projectId, docId } = await deck(new Uint8Array([1, 2, 3]), 'key');
      await attachPdf(projectId, docId, pdfTagged(2, 'old'));
      const next = pdfTagged(2, 'new');

      expect(await tickOnce(docId, await replaceOnRead(projectId, docId, next))).toBe('ran');
      await expectRetrying(docId);

      expect((await retry(docId))?.status).toBe('done');
      expect(await setsOf(docId)).toEqual(fromPdf(next, 'new', 2));
    }));

  it('a PPTX deck replaced during the baseline writes neither set, then both', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const pptx = tinyPptx([slide('a'), slide('b')]);
      const { projectId, docId } = await deck(pptx);
      await attachPdf(projectId, docId, pdfTagged(2, 'old'));
      const next = pdfTagged(2, 'new');

      expect(await tickOnce(docId, await replaceOnRead(projectId, docId, next))).toBe('ran');
      await expectRetrying(docId);

      expect((await retry(docId))?.status).toBe('done');
      expect(await setsOf(docId)).toEqual([
        ['pdf-v1', sha(next), texts('new', 2)],
        ['pptx-v1', sha(pptx), ['a', 'b']],
      ]);
    }));

  it('a PPTX deck replaced during a baseline that then fails writes nothing, then both sets', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const pptx = tinyPptx([slide('a'), slide('b')]);
      const { projectId, docId } = await deck(pptx);
      await attachPdf(projectId, docId, pdfTagged(2, 'old'));
      const next = pdfTagged(2, 'new');
      const over = {
        ...(await replaceOnRead(projectId, docId, next)),
        openPdf: async () => {
          throw new TypeError('pdf.js');
        },
      };

      expect(await tickOnce(docId, over)).toBe('ran');
      await expectRetrying(docId);

      expect((await retry(docId))?.status).toBe('done');
      expect(await setsOf(docId)).toEqual([
        ['pdf-v1', sha(next), texts('new', 2)],
        ['pptx-v1', sha(pptx), ['a', 'b']],
      ]);
    }));

  it('a PDF replaced during a run that runs out of time: retried instead of ending with the skip', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const { projectId, docId } = await deck(new Uint8Array([1, 2, 3]), 'key');
      await attachPdf(projectId, docId, pdfTagged(2, 'old'));
      const next = pdfTagged(2, 'new');

      const over = { ...(await replaceOnRead(projectId, docId, next)), maxRunMs: -1 };
      expect(await tickOnce(docId, over)).toBe('ran');
      await expectRetrying(docId);

      expect((await retry(docId))?.status).toBe('done');
      expect(await setsOf(docId)).toEqual(fromPdf(next, 'new', 2));
    }));

  it('the same PDF attached again after the write drops the rows: noticed, and extracted again', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const { projectId, docId } = await deck(new Uint8Array([1, 2, 3]), 'key');
      const pdf = pdfTagged(2, 'same');
      await attachPdf(projectId, docId, pdf);
      const cooldown = () => replace(projectId, docId, pdf);

      expect(await tickOnce(docId, { cooldownMs: 1, cooldown })).toBe('ran');
      await expectRetrying(docId);

      expect((await retry(docId))?.status).toBe('done');
      expect(await setsOf(docId)).toEqual(fromPdf(pdf, 'same', 2));
    }));

  it('a PDF replaced after the run wrote its rows is noticed after the cooldown, and extracted again', () =>
    inTx(async () => {
      const { attachPdf } = await import('./documents');
      const { projectId, docId } = await deck(new Uint8Array([1, 2, 3]), 'key');
      await attachPdf(projectId, docId, pdfTagged(2, 'old'));
      const next = pdfTagged(2, 'new');
      let written: unknown[] = [];
      const cooldown = async () => {
        written = await rowsOf(docId);
        await replace(projectId, docId, next);
      };

      expect(await tickOnce(docId, { cooldownMs: 1, cooldown })).toBe('ran');
      expect(written).toHaveLength(4);
      await expectRetrying(docId);

      expect((await retry(docId))?.status).toBe('done');
      expect(await setsOf(docId)).toEqual(fromPdf(next, 'new', 2));
    }));
});
