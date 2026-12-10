// @vitest-environment node
// pruneChangeLog against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run src/core/changes
// The table is shared and the prune is global, so this file asserts on its own rows only and cleans them up.
// Rows are inserted with a random project id and removed afterwards; nothing else is touched.
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { changeLog } from '@/db/schema';
import { pruneChangeLog } from './prune';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const projectId = randomUUID();
const row = (daysAgo: number) => ({
  projectId,
  courseSlug: 'prune-it',
  entity: 'file',
  entityId: randomUUID(),
  op: 'upsert' as const,
  createdAt: sql`now() - (${daysAgo}::int * interval '1 day')` as unknown as Date,
});
const mine = () => db.select().from(changeLog).where(eq(changeLog.projectId, projectId));

describe.skipIf(!run)('pruneChangeLog (integration)', () => {
  afterAll(async () => {
    await getSql().end();
  });
  afterEach(async () => {
    await db.delete(changeLog).where(eq(changeLog.projectId, projectId));
  });

  it('removes rows older than 30 days and keeps fresh ones', async () => {
    await db.insert(changeLog).values([row(31), row(45), row(1)]);
    // A guaranteed newer row so this test does not depend on other rows existing.
    await db.insert(changeLog).values(row(0));
    const removed = await pruneChangeLog(db);
    expect(removed).toBeGreaterThanOrEqual(2);
    const left = await mine();
    expect(left).toHaveLength(2);
  });

  it('keeps the newest row even when every row is old', async () => {
    // Other rows in the shared table may be newer; only assert the newest of ours survives when it is the head.
    const [newest] = await db.insert(changeLog).values(row(40)).returning();
    await pruneChangeLog(db);
    const [head] = await db.execute<{ max: string }>(sql`select max(id)::text as max from change_log`);
    const left = await mine();
    expect(Number(head?.max)).toBeGreaterThanOrEqual(newest?.id ?? 0);
    if (Number(head?.max) === newest?.id) expect(left).toHaveLength(1);
  });
});
