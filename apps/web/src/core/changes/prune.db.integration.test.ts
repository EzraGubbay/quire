// @vitest-environment node
// pruneChangeLog against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run src/core/changes
// The table is shared and the prune is global. Every case runs inside one transaction that first takes the same
// advisory lock the capture triggers take, so no concurrent writer can add a newer row. It empties the table inside
// that transaction and rolls back at the end, so the outcome is deterministic, no rows are left behind and the feed
// head is untouched for other tests.
import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { type Db, db, getSql } from '@/db/client';
import { changeLog } from '@/db/schema';
import { pruneChangeLog } from './prune';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const ROLLBACK = new Error('rollback');

/** Run `fn` against a locked, throwaway transaction. */
async function scoped(fn: (tx: Db, projectId: string) => Promise<void>) {
  const projectId = randomUUID();
  await db
    .transaction(async (t) => {
      await t.execute(sql`select pg_advisory_xact_lock(hashtextextended('change_log', 0))`);
      // The prune is global and prefix-based, so rows of other tests would make the outcome depend on timing.
      // Clear them inside this transaction only: the rollback restores them.
      await t.execute(sql`delete from change_log`);
      await fn(t as unknown as Db, projectId);
      throw ROLLBACK;
    })
    .catch((e) => {
      if (e !== ROLLBACK) throw e;
    });
}

const row = (projectId: string, daysAgo: number) => ({
  projectId,
  courseSlug: 'prune-it',
  entity: 'file',
  entityId: randomUUID(),
  op: 'upsert' as const,
  createdAt: sql`now() - (${daysAgo}::int * interval '1 day')` as unknown as Date,
});
const insert = async (tx: Db, projectId: string, daysAgo: number) => {
  const [r] = await tx.insert(changeLog).values(row(projectId, daysAgo)).returning();
  if (!r) throw new Error('no row');
  return r;
};
const ids = async (tx: Db, projectId: string) =>
  (
    await tx.select().from(changeLog).where(eq(changeLog.projectId, projectId)).orderBy(asc(changeLog.id))
  ).map((r) => r.id);

describe.skipIf(!run)('pruneChangeLog (integration)', () => {
  afterAll(async () => {
    await getSql().end();
  });

  it('removes old rows below the window and keeps fresh ones', () =>
    scoped(async (tx, pid) => {
      const old1 = await insert(tx, pid, 45);
      const old2 = await insert(tx, pid, 31);
      const fresh = await insert(tx, pid, 1);
      const head = await insert(tx, pid, 0);
      const removed = await pruneChangeLog(tx);
      expect(removed).toBeGreaterThanOrEqual(2);
      const left = await ids(tx, pid);
      expect(left).not.toContain(old1.id);
      expect(left).not.toContain(old2.id);
      expect(left).toEqual([fresh.id, head.id]);
    }));

  it('keeps the newest row even when every row is old', () =>
    scoped(async (tx, pid) => {
      await insert(tx, pid, 50);
      const newest = await insert(tx, pid, 40);
      await pruneChangeLog(tx);
      // The lock makes ours the highest id in the table, so it must be the one survivor of our rows.
      expect(await ids(tx, pid)).toEqual([newest.id]);
      const [head] = await tx.execute<{ max: string }>(sql`select max(id)::text as max from change_log`);
      expect(Number(head?.max)).toBe(newest.id);
    }));

  it('leaves no hole when created_at is out of id order', () =>
    scoped(async (tx, pid) => {
      // Commit order differs from timestamp order: an old-stamped row lands after a fresh-stamped one.
      const fresh = await insert(tx, pid, 1);
      const lateOld = await insert(tx, pid, 40);
      const head = await insert(tx, pid, 0);
      await pruneChangeLog(tx);
      const left = await ids(tx, pid);
      expect(left).toEqual([fresh.id, lateOld.id, head.id]);
    }));
});
