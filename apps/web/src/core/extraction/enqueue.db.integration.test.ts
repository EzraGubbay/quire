// @vitest-environment node
// Extract-job enqueue, re-extract and cancel helpers against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every test runs inside a transaction that is rolled back, so nothing is committed and nothing leaks. That matters
// for the jobs: a job worker on the same database (another test file's, or a dev server's) claims any committed
// `extract` job, which flips its status mid-test; an uncommitted row is invisible to it. It never truncates.
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { JobQueueFullError, MAX_QUEUED_PER_USER } from '@/core/jobs/queue';
import { type Db, db, getSql } from '@/db/client';
import { documents, jobs, pageExtractions, projects, users } from '@/db/schema';
import {
  cancelledError,
  cancelQueuedExtractions,
  enqueueExtraction,
  enqueueProjectExtractions,
  latestExtractJobs,
} from './enqueue';
import { PDF_V2_VERSION } from './pdf-v2';
import { EXTRACT_JOB, extractDedupeKey } from './plan';
import { PPTX_READER_VERSION } from './pptx';
import { UPLOAD_EXTRACTOR, UPLOAD_VERSION, writeExtraction } from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
let seq = 0;
const MAX_PDF = 1000;
const flags = { math: false, picture: false, chart: false, smartArt: false, table: false };

class Rollback extends Error {}
/** Run `fn` against a transaction and always roll it back (an assertion failure still propagates). */
async function inRolledBackTx(fn: (tx: Db) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await fn(tx as unknown as Db);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
async function newProject(tx: Db): Promise<string> {
  const [p] = await tx
    .insert(projects)
    .values({ slug: `extr-enq-${RUN}-${seq++}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  return p.id;
}
async function newDoc(tx: Db, projectId: string, over: Partial<typeof documents.$inferInsert> = {}) {
  const [d] = await tx
    .insert(documents)
    .values({
      projectId,
      kind: 'pdf',
      title: 'it',
      filePath: 'x/d.pdf',
      fileSize: 100,
      pageCount: 2,
      originalPath: 'x/d.original.pptx',
      ...over,
    })
    .returning();
  if (!d) throw new Error('no doc');
  return d;
}
const pages = (n: number) => Array.from({ length: n }, (_, i) => ({ pageNo: i + 1, text: 't', flags }));
const jobFor = async (tx: Db, docId: string) =>
  (
    await tx
      .select()
      .from(jobs)
      .where(sql`${jobs.type} = ${EXTRACT_JOB} and ${jobs.payload}->>'documentId' = ${docId}`)
  )[0];

afterAll(async () => {
  if (!run) return;
  await getSql().end({ timeout: 5 });
});

describe.runIf(run)('extract job enqueue (db)', () => {
  it('queues once per live key, carries requestedBy, and allows a re-enqueue after done', () =>
    inRolledBackTx(async (tx) => {
      const doc = await newDoc(tx, await newProject(tx));
      const a = await enqueueExtraction(tx, doc, { requestedBy: 'owner' });
      expect(a).toMatchObject({ queued: true, created: true });
      const b = await enqueueExtraction(tx, doc);
      expect(b).toMatchObject({ queued: true, created: false });
      const job = await jobFor(tx, doc.id);
      expect(job).toMatchObject({
        status: 'queued',
        maxAttempts: 3,
        dedupeKey: extractDedupeKey(doc.id, 'pptx-v1', PPTX_READER_VERSION),
      });
      expect(job?.payload).toEqual({ documentId: doc.id, requestedBy: 'owner' });
      await tx
        .update(jobs)
        .set({ status: 'done' })
        .where(eq(jobs.id, job?.id ?? ''));
      expect(await enqueueExtraction(tx, doc, { force: true })).toMatchObject({
        queued: true,
        created: true,
      });
    }));

  it('defaults requestedBy to system', () =>
    inRolledBackTx(async (tx) => {
      const doc = await newDoc(tx, await newProject(tx));
      await enqueueExtraction(tx, doc);
      expect((await jobFor(tx, doc.id))?.payload).toEqual({ documentId: doc.id, requestedBy: 'system' });
    }));

  it('reports why an ineligible document is not queued', () =>
    inRolledBackTx(async (tx) => {
      const doc = await newDoc(tx, await newProject(tx), { originalPath: null, filePath: null });
      expect(await enqueueExtraction(tx, doc)).toEqual({
        queued: false,
        skip: { reason: 'no_pdf_rendering', detail: 'the document has no PDF pages yet' },
      });
      expect(await jobFor(tx, doc.id)).toBeUndefined();
    }));

  it('queues a PDF-only deck under pdf-v2', () =>
    inRolledBackTx(async (tx) => {
      const doc = await newDoc(tx, await newProject(tx), { originalPath: null });
      expect(await enqueueExtraction(tx, doc)).toMatchObject({ queued: true, created: true });
      expect((await jobFor(tx, doc.id))?.dedupeKey).toBe(extractDedupeKey(doc.id, 'pdf-v2', PDF_V2_VERSION));
    }));

  it('project enqueue skips up-to-date decks, re-queues stale ones and counts ineligible ones', () =>
    inRolledBackTx(async (tx) => {
      const pid = await newProject(tx);
      const current = await newDoc(tx, pid, { fileSize: 5000 });
      await writeExtraction(tx, current.id, 'pptx-v1', PPTX_READER_VERSION, pages(2), { sourceHash: 'h' });
      const stale = await newDoc(tx, pid, { fileSize: 5000 });
      await writeExtraction(tx, stale.id, 'pptx-v1', PPTX_READER_VERSION - 1, pages(2), { sourceHash: 'h' });
      const changed = await newDoc(tx, pid, { fileSize: 5000, contentHash: 'new' });
      await writeExtraction(tx, changed.id, 'pptx-v1', PPTX_READER_VERSION, pages(2), { sourceHash: 'old' });
      const noBaseline = await newDoc(tx, pid, { fileSize: 100 });
      await writeExtraction(tx, noBaseline.id, 'pptx-v1', PPTX_READER_VERSION, pages(2), { sourceHash: 'h' });
      const ineligible = await newDoc(tx, pid, { filePath: null });

      const counts = await enqueueProjectExtractions(tx, [pid], {
        maxPdfBytes: MAX_PDF,
        requestedBy: 'owner',
      });
      expect(counts).toEqual({ queued: 3, alreadyQueued: 0, upToDate: 1, ineligible: 1 });
      expect(await jobFor(tx, current.id)).toBeUndefined();
      for (const d of [stale, changed, noBaseline]) expect(await jobFor(tx, d.id)).toBeDefined();
      expect(await jobFor(tx, ineligible.id)).toBeUndefined();

      const again = await enqueueProjectExtractions(tx, [pid], { maxPdfBytes: MAX_PDF });
      expect(again).toEqual({ queued: 0, alreadyQueued: 3, upToDate: 1, ineligible: 1 });
      const forced = await enqueueProjectExtractions(tx, [pid], { maxPdfBytes: MAX_PDF, force: true });
      expect(forced).toEqual({ queued: 1, alreadyQueued: 3, upToDate: 0, ineligible: 1 });
      expect(await enqueueProjectExtractions(tx, [], { maxPdfBytes: MAX_PDF })).toEqual({
        queued: 0,
        alreadyQueued: 0,
        upToDate: 0,
        ineligible: 0,
      });
    }));

  it('treats an .odp deck as up to date when its pdf-v2 rows read the PDF, whatever the original hashes to', () =>
    inRolledBackTx(async (tx) => {
      const pid = await newProject(tx);
      const odp = await newDoc(tx, pid, {
        fileSize: 100,
        originalPath: 'x/d.original.odp',
        contentHash: 'hash-of-the-original',
      });
      await writeExtraction(tx, odp.id, 'pdf-v2', PDF_V2_VERSION, pages(2), {
        sourceHash: 'hash-of-the-pdf',
      });
      await writeExtraction(tx, odp.id, 'pdf-v1', 1, pages(2), { sourceHash: 'hash-of-the-pdf' });
      const pdfOnly = await newDoc(tx, pid, { fileSize: 100, originalPath: null, contentHash: 'pdf-new' });
      await writeExtraction(tx, pdfOnly.id, 'pdf-v2', PDF_V2_VERSION, pages(2), { sourceHash: 'pdf-old' });
      await writeExtraction(tx, pdfOnly.id, 'pdf-v1', 1, pages(2), { sourceHash: 'pdf-old' });
      const counts = await enqueueProjectExtractions(tx, [pid], { maxPdfBytes: MAX_PDF });
      // The .odp deck is current; the PDF-only deck's PDF changed (its content hash is the PDF's), so it re-queues.
      expect(counts).toEqual({ queued: 1, alreadyQueued: 0, upToDate: 1, ineligible: 0 });
      expect(await jobFor(tx, odp.id)).toBeUndefined();
      expect(await jobFor(tx, pdfOnly.id)).toBeDefined();
    }));

  describe('a PPTX deck read by the pdf-v2 fallback', () => {
    /** A deck whose newest job is the dead pptx-v1 one, with pdf-v2 rows at `v2` and the pdf-v1 baseline. */
    async function fallbackDeck(
      tx: Db,
      o: { reader?: number; v2?: number; fileSize?: number } = {},
    ): Promise<{ pid: string; docId: string }> {
      const pid = await newProject(tx);
      const doc = await newDoc(tx, pid, { fileSize: o.fileSize ?? 100, contentHash: 'hash-of-the-original' });
      const first = await enqueueExtraction(tx, doc);
      await tx
        .update(jobs)
        .set({
          status: 'dead',
          dedupeKey: extractDedupeKey(doc.id, 'pptx-v1', o.reader ?? PPTX_READER_VERSION),
          lastError: 'ExtractionSkipped: slide_count_mismatch: visible 3, PDF pages 2',
        })
        .where(eq(jobs.id, first.queued ? first.jobId : ''));
      await writeExtraction(tx, doc.id, 'pdf-v2', o.v2 ?? PDF_V2_VERSION, pages(2), {
        sourceHash: 'hash-of-the-pdf',
      });
      await writeExtraction(tx, doc.id, 'pdf-v1', 1, pages(2), { sourceHash: 'hash-of-the-pdf' });
      return { pid, docId: doc.id };
    }
    const queuedFor = async (tx: Db, docId: string) =>
      (
        await tx
          .select()
          .from(jobs)
          .where(sql`${jobs.status} = 'queued' and ${jobs.payload}->>'documentId' = ${docId}`)
          .orderBy(jobs.id)
      ).map((j) => j.dedupeKey);
    const counted = (over: object) => ({
      queued: 0,
      alreadyQueued: 0,
      upToDate: 0,
      ineligible: 0,
      ...over,
    });

    it('is up to date, unless forced', () =>
      inRolledBackTx(async (tx) => {
        const { pid, docId } = await fallbackDeck(tx);
        expect(await enqueueProjectExtractions(tx, [pid], { maxPdfBytes: MAX_PDF })).toEqual(
          counted({ upToDate: 1 }),
        );
        expect(await queuedFor(tx, docId)).toEqual([]);
        expect(await enqueueProjectExtractions(tx, [pid], { maxPdfBytes: MAX_PDF, force: true })).toEqual(
          counted({ queued: 1 }),
        );
        expect(await queuedFor(tx, docId)).toEqual([extractDedupeKey(docId, 'pptx-v1', PPTX_READER_VERSION)]);
      }));

    it('is tried with pptx-v1 again after a reader version bump, and re-read after a pdf-v2 one', () =>
      inRolledBackTx(async (tx) => {
        for (const old of [{ reader: PPTX_READER_VERSION - 1 }, { v2: PDF_V2_VERSION - 1 }]) {
          const { pid, docId } = await fallbackDeck(tx, old);
          expect(await enqueueProjectExtractions(tx, [pid], { maxPdfBytes: MAX_PDF })).toEqual(
            counted({ queued: 1 }),
          );
          expect(await queuedFor(tx, docId)).toHaveLength(1);
        }
      }));

    it('is ineligible when its PDF is over the pdf-v2 limit', () =>
      inRolledBackTx(async (tx) => {
        const { pid, docId } = await fallbackDeck(tx, { fileSize: MAX_PDF + 1 });
        expect(await enqueueProjectExtractions(tx, [pid], { maxPdfBytes: MAX_PDF })).toEqual(
          counted({ ineligible: 1 }),
        );
        expect(await queuedFor(tx, docId)).toEqual([]);
      }));
  });

  it('does not count an upload set as an extraction', () =>
    inRolledBackTx(async (tx) => {
      const pid = await newProject(tx);
      const doc = await newDoc(tx, pid, { originalPath: null });
      await writeExtraction(tx, doc.id, UPLOAD_EXTRACTOR, UPLOAD_VERSION, pages(2));
      const counts = await enqueueProjectExtractions(tx, [pid], { maxPdfBytes: MAX_PDF });
      expect(counts).toEqual({ queued: 1, alreadyQueued: 0, upToDate: 0, ineligible: 0 });
    }));

  it('counts an oversize pdf-v2 PDF as ineligible and queues nothing, even when forced', () =>
    inRolledBackTx(async (tx) => {
      const pid = await newProject(tx);
      const big = await newDoc(tx, pid, { originalPath: null, fileSize: MAX_PDF + 1 });
      for (const force of [false, true]) {
        const counts = await enqueueProjectExtractions(tx, [pid], { maxPdfBytes: MAX_PDF, force });
        expect(counts).toEqual({ queued: 0, alreadyQueued: 0, upToDate: 0, ineligible: 1 });
      }
      expect(await jobFor(tx, big.id)).toBeUndefined();
    }));

  it('cancels queued and retrying jobs of one project only, never a running one', () =>
    inRolledBackTx(async (tx) => {
      const [pa, pb] = [await newProject(tx), await newProject(tx)];
      const [queued, retrying, running, other] = [
        await newDoc(tx, pa),
        await newDoc(tx, pa),
        await newDoc(tx, pa),
        await newDoc(tx, pb),
      ];
      for (const d of [queued, retrying, running, other]) await enqueueExtraction(tx, d);
      await tx
        .update(jobs)
        .set({ status: 'failed' })
        .where(eq(jobs.id, (await jobFor(tx, retrying.id))?.id ?? ''));
      await tx
        .update(jobs)
        .set({ status: 'running' })
        .where(eq(jobs.id, (await jobFor(tx, running.id))?.id ?? ''));

      expect(await cancelQueuedExtractions(tx, { projectId: pa, cancelledBy: 'owner' })).toBe(2);
      expect(await jobFor(tx, queued.id)).toMatchObject({
        status: 'dead',
        lastError: cancelledError('owner'),
      });
      expect(await jobFor(tx, retrying.id)).toMatchObject({
        status: 'dead',
        lastError: cancelledError('owner'),
      });
      expect((await jobFor(tx, running.id))?.status).toBe('running');
      expect((await jobFor(tx, other.id))?.status).toBe('queued');
    }));

  it('a course re-extract is not stopped by the per-user cap, while a single enqueue is', () =>
    inRolledBackTx(async (tx) => {
      const [u] = await tx
        .insert(users)
        .values({ displayName: `it-${RUN}` })
        .returning({ id: users.id });
      const userId = u?.id ?? '';
      const waiting = Array.from({ length: MAX_QUEUED_PER_USER }, () => ({
        type: `it-cap-${RUN}`,
        payload: {},
        userId,
      }));
      await tx.insert(jobs).values(waiting);
      const pid = await newProject(tx);
      const single = await newDoc(tx, pid);
      await expect(enqueueExtraction(tx, single, { userId })).rejects.toThrow(JobQueueFullError);
      const counts = await enqueueProjectExtractions(tx, [pid], { userId, maxPdfBytes: MAX_PDF });
      expect(counts).toMatchObject({ queued: 1 });
      expect((await jobFor(tx, single.id))?.userId).toBe(userId);
    }));

  it('finds the newest extract job per document', () =>
    inRolledBackTx(async (tx) => {
      const doc = await newDoc(tx, await newProject(tx));
      const first = await enqueueExtraction(tx, doc);
      await tx
        .update(jobs)
        // now() is fixed inside a transaction, so age the first job to give the two distinct creation times.
        .set({ status: 'done', createdAt: sql`now() - interval '1 minute'` })
        .where(eq(jobs.id, first.queued ? first.jobId : ''));
      const second = await enqueueExtraction(tx, doc, { force: true });
      const latest = await latestExtractJobs(tx, [doc.id, randomUUID()]);
      expect(latest.size).toBe(1);
      expect(latest.get(doc.id)?.id).toBe(second.queued ? second.jobId : '');
      expect((await latestExtractJobs(tx, [])).size).toBe(0);
      expect(
        (await tx.select().from(pageExtractions).where(eq(pageExtractions.documentId, doc.id))).length,
      ).toBe(0);
    }));
});
