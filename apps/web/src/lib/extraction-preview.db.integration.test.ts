// @vitest-environment node
// The extraction preview loaders against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to this run (run-unique projects) and is deleted afterwards; it never truncates.
import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { enqueueExtraction } from '@/core/extraction/enqueue';
import { PDF_V2_VERSION } from '@/core/extraction/pdf-v2';
import { EXTRACT_JOB, extractDedupeKey, PDF_V1_VERSION } from '@/core/extraction/plan';
import { PPTX_READER_VERSION } from '@/core/extraction/pptx';
import { UPLOAD_EXTRACTOR, UPLOAD_VERSION, writeExtraction } from '@/core/extraction/store';
import { db, getSql } from '@/db/client';
import { documentPages, documents, jobs, projects, sessions } from '@/db/schema';
import { loadExtractionDiff, loadExtractionOverview } from './extraction-preview';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];
const flags = { math: false, picture: false, chart: false, smartArt: false, table: false };

async function newProject(): Promise<string> {
  const [p] = await db
    .insert(projects)
    .values({ slug: `extr-prev-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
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
      title: 'Deck',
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

describe.runIf(run)('extraction preview loaders (db)', () => {
  it('lists the course decks with a status, a session label and counts', async () => {
    const projectId = await newProject();
    const [session] = await db
      .insert(sessions)
      .values({ projectId, kind: 'lecture', number: 3, title: 'Sync' })
      .returning();
    const queued = await newDoc(projectId, { title: 'A queued', sessionId: session?.id ?? null });
    const plain = await newDoc(projectId, { title: 'B plain', originalPath: null, filePath: null });
    await newDoc(await newProject(), { title: 'other course' });
    await enqueueExtraction(db, queued);

    const { docs, counts } = await loadExtractionOverview(projectId);
    expect(docs.map((d) => d.title)).toEqual(['A queued', 'B plain']);
    expect(docs[0]).toMatchObject({ id: queued.id, sessionLabel: 'Lecture 3 — Sync' });
    expect(docs[0]?.status.state).toBe('queued');
    expect(docs[1]).toMatchObject({
      id: plain.id,
      status: { state: 'not_eligible', reason: 'no_pdf_rendering' },
    });
    expect(counts).toMatchObject({ queued: 1, not_eligible: 1, done: 0 });
  });

  it('marks stored rows done, and a version below the current one stale', async () => {
    const projectId = await newProject();
    const doc = await newDoc(projectId, { contentHash: 'h1' });
    const pages = [1, 2].map((pageNo) => ({ pageNo, text: `slide ${pageNo}`, flags }));
    await writeExtraction(db, doc.id, 'pptx-v1', PPTX_READER_VERSION, pages, { sourceHash: 'h1' });
    expect((await loadExtractionOverview(projectId)).docs[0]?.status).toMatchObject({
      state: 'done',
      sourceChanged: false,
    });
    await db.update(documents).set({ contentHash: 'h2' }).where(eq(documents.id, doc.id));
    expect((await loadExtractionOverview(projectId)).docs[0]?.status.sourceChanged).toBe(true);
    await writeExtraction(db, doc.id, 'pptx-v1', PPTX_READER_VERSION + 1, pages, { sourceHash: 'h1' });
    expect((await loadExtractionOverview(projectId)).docs[0]?.status.version).toBe(PPTX_READER_VERSION + 1);
  });

  it('does not count an upload set as an extraction', async () => {
    const projectId = await newProject();
    const doc = await newDoc(projectId);
    const pages = [1, 2].map((pageNo) => ({ pageNo, text: `slide ${pageNo}`, flags }));
    await writeExtraction(db, doc.id, UPLOAD_EXTRACTOR, UPLOAD_VERSION, pages);
    expect((await loadExtractionOverview(projectId)).docs[0]?.status.state).not.toBe('done');
  });

  it("names the extraction Claude would be served with the reader's own rule, null when it would not serve one", async () => {
    const projectId = await newProject();
    const doc = await newDoc(projectId, { contentHash: 'h1' });
    const pages = [1, 2].map((pageNo) => ({ pageNo, text: `slide ${pageNo}`, flags }));
    await writeExtraction(db, doc.id, 'pptx-v1', PPTX_READER_VERSION, pages, { sourceHash: 'h1' });
    expect((await loadExtractionDiff(projectId, doc.id))?.claudeSource).toEqual({
      extractor: 'pptx-v1',
      version: PPTX_READER_VERSION,
    });
    // The source changed since extraction: the reader would not serve it.
    await db.update(documents).set({ contentHash: 'h2' }).where(eq(documents.id, doc.id));
    expect((await loadExtractionDiff(projectId, doc.id))?.claudeSource).toBeNull();
    // Rows from an older reader version are never served.
    const old = await newDoc(projectId, { title: 'Old', contentHash: 'h1' });
    await writeExtraction(db, old.id, 'pptx-v1', PPTX_READER_VERSION - 1, pages, { sourceHash: 'h1' });
    expect((await loadExtractionDiff(projectId, old.id))?.claudeSource).toBeNull();
  });

  it('marks a PDF-only deck done from its pdf-v2 rows, with no source-changed marker, and diffs against them', async () => {
    const projectId = await newProject();
    const plain = await newDoc(projectId, { originalPath: null, contentHash: 'pdf-hash' });
    const odp = await newDoc(projectId, {
      title: 'Deck odp',
      originalPath: 'x/d.original.odp',
      contentHash: 'original-hash',
    });
    const pages = [1, 2].map((pageNo) => ({ pageNo, text: `v2 page ${pageNo}`, flags }));
    await writeExtraction(db, plain.id, 'pdf-v2', PDF_V2_VERSION, pages, { sourceHash: 'pdf-hash' });
    await writeExtraction(db, odp.id, 'pdf-v2', PDF_V2_VERSION, pages, { sourceHash: 'pdf-rendering-hash' });
    // A pptx-v1 row on the same document is not what its plan reads.
    await writeExtraction(db, plain.id, 'pptx-v1', PPTX_READER_VERSION, pages, { sourceHash: 'other' });
    const { docs, counts } = await loadExtractionOverview(projectId);
    expect(docs.map((d) => [d.extractor, d.status.state, d.status.sourceChanged])).toEqual([
      ['pdf-v2', 'done', false],
      ['pdf-v2', 'done', false],
    ]);
    expect(counts).toMatchObject({ done: 2, stale: 0 });
    const diff = await loadExtractionDiff(projectId, odp.id);
    expect(diff).toMatchObject({ v2Extractor: 'pdf-v2', v2Version: PDF_V2_VERSION });
    expect(diff?.pages.map((p) => p.v2?.text)).toEqual(['v2 page 1', 'v2 page 2']);
    await writeExtraction(db, plain.id, 'pdf-v2', PDF_V2_VERSION, pages, { sourceHash: 'older-pdf' });
    expect((await loadExtractionOverview(projectId, { docId: plain.id })).docs[0]?.status.sourceChanged).toBe(
      true,
    );
  });

  it('shows a deck read by the pdf-v2 fallback as done, with the reason, and diffs against pdf-v2', async () => {
    const projectId = await newProject();
    const doc = await newDoc(projectId, { contentHash: 'hash-of-the-original' });
    // Inserted as already dead, so no job worker on this database can claim it.
    await db.insert(jobs).values({
      type: EXTRACT_JOB,
      payload: { documentId: doc.id, requestedBy: 'system' },
      status: 'dead',
      dedupeKey: extractDedupeKey(doc.id, 'pptx-v1', PPTX_READER_VERSION),
      lastError: 'ExtractionSkipped: slide_count_mismatch: visible 3, PDF pages 2',
    });
    const pages = [1, 2].map((pageNo) => ({ pageNo, text: `v2 page ${pageNo}`, flags }));
    await writeExtraction(db, doc.id, 'pdf-v2', PDF_V2_VERSION, pages, { sourceHash: 'hash-of-the-pdf' });

    const { docs, counts } = await loadExtractionOverview(projectId);
    expect(docs[0]).toMatchObject({
      extractor: 'pdf-v2',
      status: {
        state: 'done',
        reason: 'slide_count_mismatch',
        detail: 'read from the PDF rendering instead',
        sourceChanged: false,
      },
    });
    expect(counts).toMatchObject({ done: 1, skipped: 0 });
    const diff = await loadExtractionDiff(projectId, doc.id);
    expect(diff).toMatchObject({
      v2Extractor: 'pdf-v2',
      v2Version: PDF_V2_VERSION,
      claudeSource: { extractor: 'pdf-v2', version: PDF_V2_VERSION },
    });
    expect(diff?.pages.map((p) => p.v2?.text)).toEqual(['v2 page 1', 'v2 page 2']);
  });

  it('compares the baseline (or stored page text) with the v2 rows, per page', async () => {
    const projectId = await newProject();
    const doc = await newDoc(projectId);
    await db.insert(documentPages).values([
      { documentId: doc.id, pageNo: 1, text: 'stored one' },
      { documentId: doc.id, pageNo: 2, text: 'stored two' },
    ]);
    await writeExtraction(
      db,
      doc.id,
      'pptx-v1',
      PPTX_READER_VERSION,
      [
        { pageNo: 1, text: 'stored one', flags },
        { pageNo: 2, text: 'new two', flags },
      ],
      { sourceHash: 'h' },
    );
    const stored = await loadExtractionDiff(projectId, doc.id);
    expect(stored).toMatchObject({ v1Source: 'stored', v2Version: PPTX_READER_VERSION });
    expect(stored?.pages.map((p) => p.differs)).toEqual([false, true]);

    await writeExtraction(
      db,
      doc.id,
      'pdf-v1',
      PDF_V1_VERSION,
      [
        { pageNo: 1, text: 'baseline one', flags },
        { pageNo: 2, text: 'new two', flags },
      ],
      { sourceHash: 'h' },
    );
    const base = await loadExtractionDiff(projectId, doc.id);
    expect(base?.v1Source).toBe('baseline');
    expect(base?.pages.map((p) => p.differs)).toEqual([true, false]);
  });

  it('compares against the kept upload text, not the flipped rows', async () => {
    const projectId = await newProject();
    const doc = await newDoc(projectId);
    await db.insert(documentPages).values([
      { documentId: doc.id, pageNo: 1, text: 'new one' },
      { documentId: doc.id, pageNo: 2, text: 'new two' },
    ]);
    const set = (a: string, b: string) => [a, b].map((text, i) => ({ pageNo: i + 1, text, flags }));
    await writeExtraction(db, doc.id, UPLOAD_EXTRACTOR, UPLOAD_VERSION, set('old one', 'new two'));
    await writeExtraction(db, doc.id, 'pptx-v1', PPTX_READER_VERSION, set('new one', 'new two'));
    const diff = await loadExtractionDiff(projectId, doc.id);
    expect(diff?.v1Source).toBe('stored');
    expect(diff?.pages.map((p) => p.v1?.text)).toEqual(['old one', 'new two']);
    expect(diff?.pages.map((p) => p.differs)).toEqual([true, false]);
  });

  it('does not show a document of another course', async () => {
    const doc = await newDoc(await newProject());
    expect(await loadExtractionDiff(await newProject(), doc.id)).toBeUndefined();
  });
});
