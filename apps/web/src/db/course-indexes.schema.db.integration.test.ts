// @vitest-environment node
// course_indexes (defaults, CHECKs, unique (project, key), cascade) against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { courseIndexes, projects } from '@/db/schema';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newProject() {
  const [p] = await db
    .insert(projects)
    .values({ slug: `idx-schema-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}

const base: Omit<typeof courseIndexes.$inferInsert, 'projectId'> = {
  key: 'alpha',
  kind: 'cards',
  title: 'Alpha',
  data: { cards: [] },
};

describe.skipIf(!run)('course_indexes schema (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('defaults to a draft at revision 1 with no actor', async () => {
    const p = await newProject();
    const [row] = await db
      .insert(courseIndexes)
      .values({ projectId: p.id, ...base })
      .returning();
    expect(row?.draft).toBe(true);
    expect(row?.revision).toBe(1);
    expect(row?.actorLogin).toBeNull();
    expect(row?.createdAt).toBeInstanceOf(Date);
  });

  it.each([
    ['an unknown kind', { kind: 'bogus' }],
    ['a key with an uppercase letter', { key: 'Alpha' }],
    ['a key with a space', { key: 'al pha' }],
    ['a key starting with a dash', { key: '-alpha' }],
    ['an empty title', { title: '' }],
    ['a title over 200 characters', { title: 'x'.repeat(201) }],
    ['revision 0', { revision: 0 }],
    ['array data', { data: [] }],
  ])('rejects %s', async (_name, patch) => {
    const p = await newProject();
    await expect(
      db.insert(courseIndexes).values({ projectId: p.id, ...base, ...patch } as never),
    ).rejects.toThrow();
  });

  it('rejects a duplicate (project, key) but allows the same key in another project', async () => {
    const a = await newProject();
    const b = await newProject();
    await db.insert(courseIndexes).values({ projectId: a.id, ...base });
    await expect(db.insert(courseIndexes).values({ projectId: a.id, ...base })).rejects.toThrow();
    await db.insert(courseIndexes).values({ projectId: b.id, ...base });
    const rows = await db
      .select({ projectId: courseIndexes.projectId })
      .from(courseIndexes)
      .where(eq(courseIndexes.key, 'alpha'))
      .orderBy(courseIndexes.id);
    expect(rows.filter((r) => r.projectId === a.id || r.projectId === b.id)).toHaveLength(2);
  });

  it('cascades from the project', async () => {
    const p = await newProject();
    await db.insert(courseIndexes).values({ projectId: p.id, ...base });
    await db.delete(projects).where(eq(projects.id, p.id));
    const [n] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(courseIndexes)
      .where(eq(courseIndexes.projectId, p.id));
    expect(n?.n).toBe(0);
  });
});
