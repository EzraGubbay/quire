// @vitest-environment node
// The session_repairs table against a real, migrated Postgres. Opt-in, like the other db.integration tests:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run sessions/repair.db.integration
// Every row belongs to a run-unique project and is deleted afterwards; never truncates.
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects, sessionRepairs } from '@/db/schema';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

describe.skipIf(!run)('session_repairs table (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('has the expected columns and index', async () => {
    const cols = await db.execute<{ column_name: string }>(
      sql`select column_name from information_schema.columns where table_name = 'session_repairs' order by column_name`,
    );
    expect(cols.map((c) => c.column_name)).toEqual(
      [
        'actor_login',
        'anomaly_id',
        'applied_at',
        'choice',
        'created_at',
        'id',
        'inverse',
        'ops',
        'project_id',
        'undone_at',
      ].sort(),
    );
    const idx = await db.execute<{ indexname: string }>(
      sql`select indexname from pg_indexes where tablename = 'session_repairs'`,
    );
    expect(idx.map((i) => i.indexname)).toContain('session_repairs_project_idx');
  });

  it('cascades with the project and allows a null actor', async () => {
    const [p] = await db
      .insert(projects)
      .values({ slug: `repair-shape-${RUN}`, name: 'Repair shape', kind: 'course' })
      .returning();
    if (!p) throw new Error('no project');
    projectIds.push(p.id);
    await db
      .insert(sessionRepairs)
      .values({
        projectId: p.id,
        anomalyId: 'empty_session:x',
        choice: { kind: 'delete' },
        ops: [],
        inverse: [],
      });
    const [row] = await db.select().from(sessionRepairs).where(eq(sessionRepairs.projectId, p.id));
    expect(row?.actorLogin).toBeNull();
    await db.delete(projects).where(eq(projects.id, p.id));
    expect(await db.select().from(sessionRepairs).where(eq(sessionRepairs.projectId, p.id))).toEqual([]);
  });
});
