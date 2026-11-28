// @vitest-environment node
// Extract-job enqueue, re-extract and cancel helpers against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to this run (run-unique projects; jobs are found through this run's document ids) and is deleted
// afterwards; it never truncates.
import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { documents, jobs, pageExtractions, projects } from '@/db/schema';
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
import { writeExtraction } from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];
const MAX_PDF = 1000;
const flags = { math: false, picture: false, chart: false, smartArt: false, table: false };

async function newProject(): Promise<string> {
  const [p] = await db
    .insert(projects)
    .values({ slug: `extr-enq-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p.id;
}
async function newDoc(projectId: string, over: Partial<typeof documents.$inferInsert> = {}) {
  const [d] = await db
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
const jobFor = async (docId: string) =>
  (
    await db
      .select()
      .from(jobs)
      .where(sql`${jobs.type} = ${EXTRACT_JOB} and ${jobs.payload}->>'documentId' = ${docId}`)
  )[0];

afterAll(async () => {
  if (!run) return;
  if (projectIds.length > 0) {
    const docs = await db
      .select({ id: documents.id })
      .from(documents)
      .where(inArray(documents.projectId, projectIds));
    const ids = docs.map((d) => d.id);
    if (ids.length > 0) {
      await db
        .delete(jobs)
        .where(sql`${jobs.type} = ${EXTRACT_JOB} and ${jobs.payload}->>'documentId' in ${ids}`);
    }
    await db.delete(projects).where(inArray(projects.id, projectIds));
  }
  await getSql().end({ timeout: 5 });
});

describe.runIf(run)('extract job enqueue (db)', () => {
  it('queues once per live key, carries requestedBy, and allows a re-enqueue after done', async () => {
    const doc = await newDoc(await newProject());
    const a = await enqueueExtraction(db, doc, { requestedBy: 'owner' });
    expect(a).toMatchObject({ queued: true, created: true });
    const b = await enqueueExtraction(db, doc);
    expect(b).toMatchObject({ queued: true, created: false });
    const job = await jobFor(doc.id);
    expect(job).toMatchObject({
      status: 'queued',
      maxAttempts: 3,
      dedupeKey: extractDedupeKey(doc.id, 'pptx-v1', PPTX_READER_VERSION),
    });
    expect(job?.payload).toEqual({ documentId: doc.id, requestedBy: 'owner' });
    await db
      .update(jobs)
      .set({ status: 'done' })
      .where(eq(jobs.id, job?.id ?? ''));
    expect(await enqueueExtraction(db, doc, { force: true })).toMatchObject({ queued: true, created: true });
  });

  it('defaults requestedBy to system', async () => {
    const doc = await newDoc(await newProject());
    await enqueueExtraction(db, doc);
    expect((await jobFor(doc.id))?.payload).toEqual({ documentId: doc.id, requestedBy: 'system' });
  });

  it('reports why an ineligible document is not queued', async () => {
    const doc = await newDoc(await newProject(), { originalPath: null, filePath: null });
    expect(await enqueueExtraction(db, doc)).toEqual({
      queued: false,
      skip: { reason: 'no_pdf_rendering', detail: 'the document has no PDF pages yet' },
    });
    expect(await jobFor(doc.id)).toBeUndefined();
  });

  it('queues a PDF-only deck under pdf-v2', async () => {
    const doc = await newDoc(await newProject(), { originalPath: null });
    expect(await enqueueExtraction(db, doc)).toMatchObject({ queued: true, created: true });
    expect((await jobFor(doc.id))?.dedupeKey).toBe(extractDedupeKey(doc.id, 'pdf-v2', PDF_V2_VERSION));
  });

  it('project enqueue skips up-to-date decks, re-queues stale ones and counts ineligible ones', async () => {
    const pid = await newProject();
    const current = await newDoc(pid, { fileSize: 5000 });
    await writeExtraction(db, current.id, 'pptx-v1', PPTX_READER_VERSION, pages(2), { sourceHash: 'h' });
    const stale = await newDoc(pid, { fileSize: 5000 });
    await writeExtraction(db, stale.id, 'pptx-v1', PPTX_READER_VERSION - 1, pages(2), { sourceHash: 'h' });
    const changed = await newDoc(pid, { fileSize: 5000, contentHash: 'new' });
    await writeExtraction(db, changed.id, 'pptx-v1', PPTX_READER_VERSION, pages(2), { sourceHash: 'old' });
    const noBaseline = await newDoc(pid, { fileSize: 100 });
    await writeExtraction(db, noBaseline.id, 'pptx-v1', PPTX_READER_VERSION, pages(2), { sourceHash: 'h' });
    const ineligible = await newDoc(pid, { filePath: null });

    const counts = await enqueueProjectExtractions(db, [pid], { maxPdfBytes: MAX_PDF, requestedBy: 'owner' });
    expect(counts).toEqual({ queued: 3, alreadyQueued: 0, upToDate: 1, ineligible: 1 });
    expect(await jobFor(current.id)).toBeUndefined();
    for (const d of [stale, changed, noBaseline]) expect(await jobFor(d.id)).toBeDefined();
    expect(await jobFor(ineligible.id)).toBeUndefined();

    const again = await enqueueProjectExtractions(db, [pid], { maxPdfBytes: MAX_PDF });
    expect(again).toEqual({ queued: 0, alreadyQueued: 3, upToDate: 1, ineligible: 1 });
    const forced = await enqueueProjectExtractions(db, [pid], { maxPdfBytes: MAX_PDF, force: true });
    expect(forced).toEqual({ queued: 1, alreadyQueued: 3, upToDate: 0, ineligible: 1 });
    expect(await enqueueProjectExtractions(db, [], { maxPdfBytes: MAX_PDF })).toEqual({
      queued: 0,
      alreadyQueued: 0,
      upToDate: 0,
      ineligible: 0,
    });
  });

  it('treats an .odp deck as up to date when its pdf-v2 rows read the PDF, whatever the original hashes to', async () => {
    const pid = await newProject();
    const odp = await newDoc(pid, {
      fileSize: 100,
      originalPath: 'x/d.original.odp',
      contentHash: 'hash-of-the-original',
    });
    await writeExtraction(db, odp.id, 'pdf-v2', PDF_V2_VERSION, pages(2), { sourceHash: 'hash-of-the-pdf' });
    await writeExtraction(db, odp.id, 'pdf-v1', 1, pages(2), { sourceHash: 'hash-of-the-pdf' });
    const pdfOnly = await newDoc(pid, { fileSize: 100, originalPath: null, contentHash: 'pdf-new' });
    await writeExtraction(db, pdfOnly.id, 'pdf-v2', PDF_V2_VERSION, pages(2), { sourceHash: 'pdf-old' });
    await writeExtraction(db, pdfOnly.id, 'pdf-v1', 1, pages(2), { sourceHash: 'pdf-old' });
    const counts = await enqueueProjectExtractions(db, [pid], { maxPdfBytes: MAX_PDF });
    // The .odp deck is current; the PDF-only deck's PDF changed (its content hash is the PDF's), so it re-queues.
    expect(counts).toEqual({ queued: 1, alreadyQueued: 0, upToDate: 1, ineligible: 0 });
    expect(await jobFor(odp.id)).toBeUndefined();
    expect(await jobFor(pdfOnly.id)).toBeDefined();
  });

  it('counts an oversize pdf-v2 PDF as ineligible and queues nothing, even when forced', async () => {
    const pid = await newProject();
    const big = await newDoc(pid, { originalPath: null, fileSize: MAX_PDF + 1 });
    for (const force of [false, true]) {
      const counts = await enqueueProjectExtractions(db, [pid], { maxPdfBytes: MAX_PDF, force });
      expect(counts).toEqual({ queued: 0, alreadyQueued: 0, upToDate: 0, ineligible: 1 });
    }
    expect(await jobFor(big.id)).toBeUndefined();
  });

  it('cancels queued and retrying jobs of one project only, never a running one', async () => {
    const [pa, pb] = [await newProject(), await newProject()];
    const [queued, retrying, running, other] = [
      await newDoc(pa),
      await newDoc(pa),
      await newDoc(pa),
      await newDoc(pb),
    ];
    for (const d of [queued, retrying, running, other]) await enqueueExtraction(db, d);
    await db
      .update(jobs)
      .set({ status: 'failed' })
      .where(eq(jobs.id, (await jobFor(retrying.id))?.id ?? ''));
    await db
      .update(jobs)
      .set({ status: 'running' })
      .where(eq(jobs.id, (await jobFor(running.id))?.id ?? ''));

    expect(await cancelQueuedExtractions(db, { projectId: pa, cancelledBy: 'owner' })).toBe(2);
    expect(await jobFor(queued.id)).toMatchObject({ status: 'dead', lastError: cancelledError('owner') });
    expect(await jobFor(retrying.id)).toMatchObject({ status: 'dead', lastError: cancelledError('owner') });
    expect((await jobFor(running.id))?.status).toBe('running');
    expect((await jobFor(other.id))?.status).toBe('queued');
  });

  it('finds the newest extract job per document', async () => {
    const doc = await newDoc(await newProject());
    const first = await enqueueExtraction(db, doc);
    await db
      .update(jobs)
      .set({ status: 'done' })
      .where(eq(jobs.id, first.queued ? first.jobId : ''));
    const second = await enqueueExtraction(db, doc, { force: true });
    const latest = await latestExtractJobs(db, [doc.id, randomUUID()]);
    expect(latest.size).toBe(1);
    expect(latest.get(doc.id)?.id).toBe(second.queued ? second.jobId : '');
    expect((await latestExtractJobs(db, [])).size).toBe(0);
    expect(
      (await db.select().from(pageExtractions).where(eq(pageExtractions.documentId, doc.id))).length,
    ).toBe(0);
  });
});
