// @vitest-environment node
// Queueing pages-sync jobs against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every test runs inside a transaction that is rolled back, so no job is ever visible to a worker and nothing leaks.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { MAX_QUEUED_PER_USER } from '@/core/jobs/queue';
import { type Db, db, getSql } from '@/db/client';
import { documentPages, documents, jobs, projects, users } from '@/db/schema';
import { enqueueDocumentPagesSync, enqueuePagesSync } from './pages-enqueue';
import { PAGES_SYNC_JOB } from './pages-sync';
import { PPTX_READER_VERSION } from './pptx';
import { writeExtraction } from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
let seq = 0;
const flags = { math: false, picture: false, chart: false, smartArt: false, table: false };

class Rollback extends Error {}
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
async function newProject(tx: Db, kind: 'course' | 'research' = 'course'): Promise<string> {
  const [p] = await tx
    .insert(projects)
    .values({ slug: `pages-enq-${RUN}-${seq++}`, name: 'it', kind })
    .returning();
  if (!p) throw new Error('no project');
  return p.id;
}
/** A deck with upload text 'old' and, when given, a current v2 extraction. */
async function newDoc(tx: Db, projectId: string, v2?: string): Promise<string> {
  const [d] = await tx
    .insert(documents)
    .values({
      projectId,
      kind: 'pdf',
      title: 'it',
      filePath: 'x/d.pdf',
      pageCount: 1,
      originalPath: 'x/d.original.pptx',
    })
    .returning();
  if (!d) throw new Error('no doc');
  await tx.insert(documentPages).values({ documentId: d.id, pageNo: 1, text: 'old' });
  if (v2 !== undefined)
    await writeExtraction(tx, d.id, 'pptx-v1', PPTX_READER_VERSION, [{ pageNo: 1, text: v2, flags }]);
  return d.id;
}
const jobsFor = (tx: Db, documentId: string) =>
  tx
    .select()
    .from(jobs)
    .where(sql`${jobs.type} = ${PAGES_SYNC_JOB} and ${jobs.payload}->>'documentId' = ${documentId}`)
    .orderBy(jobs.dedupeKey);
const current = { embeddingsCurrent: async () => true };

afterAll(async () => {
  if (!run) return;
  await getSql().end({ timeout: 5 });
});

describe.skipIf(!run)('pages-sync enqueue (db)', () => {
  it('queues only the course documents whose rows would change, and records who asked', () =>
    inRolledBackTx(async (tx) => {
      const course = await newProject(tx);
      const changed = await newDoc(tx, course, 'new');
      const same = await newDoc(tx, course, 'old');
      const noV2 = await newDoc(tx, course);
      const research = await newProject(tx, 'research');
      const paper = await newDoc(tx, research, 'new');

      const opts = { mode: 'v2' as const, requestedBy: 'user-a' };
      expect(await enqueuePagesSync(tx, [course, research], opts, current)).toEqual({
        queued: 1,
        alreadyQueued: 0,
        upToDate: 2,
      });
      expect((await jobsFor(tx, changed))[0]?.payload).toEqual({
        documentId: changed,
        requestedBy: 'user-a',
      });
      for (const id of [same, noV2, paper]) expect(await jobsFor(tx, id)).toEqual([]);
      expect(await enqueuePagesSync(tx, [course], opts, current)).toEqual({
        queued: 0,
        alreadyQueued: 1,
        upToDate: 2,
      });
      expect(await enqueuePagesSync(tx, [], opts, current)).toEqual({
        queued: 0,
        alreadyQueued: 0,
        upToDate: 0,
      });
    }));

  it('queues a document whose chunks are stale even though its rows match', () =>
    inRolledBackTx(async (tx) => {
      const course = await newProject(tx);
      await newDoc(tx, course, 'old');
      const stale = { embeddingsCurrent: async () => false };
      expect(await enqueuePagesSync(tx, [course], { mode: 'v2' }, stale)).toMatchObject({ queued: 1 });
    }));

  it('the pages switch is not stopped by the per-user cap', () =>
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
      const course = await newProject(tx);
      const id = await newDoc(tx, course, 'new');
      expect(await enqueuePagesSync(tx, [course], { mode: 'v2', userId }, current)).toMatchObject({
        queued: 1,
      });
      expect((await jobsFor(tx, id))[0]?.userId).toBe(userId);
    }));

  it('keys a job by document and mode, so switching back is never swallowed by a live job', () =>
    inRolledBackTx(async (tx) => {
      const id = await newDoc(tx, await newProject(tx), 'new');
      expect((await enqueueDocumentPagesSync(tx, id, 'v2')).created).toBe(true);
      expect((await enqueueDocumentPagesSync(tx, id, 'v2')).created).toBe(false);
      expect((await enqueueDocumentPagesSync(tx, id, 'legacy')).created).toBe(true);
      expect((await jobsFor(tx, id)).map((j) => (j.payload as { requestedBy: string }).requestedBy)).toEqual([
        'system',
        'system',
      ]);
    }));
});
