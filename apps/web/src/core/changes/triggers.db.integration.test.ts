// @vitest-environment node
// change_log commit-time triggers against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run src/core/changes
// Every row belongs to run-unique projects and is deleted afterwards (the project cascade); the change_log
// table is shared, so each assertion filters by this run's project ids.
import { randomUUID } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { changeLog, documents, notes, projects, sessions } from '@/db/schema';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newProject(kind: 'course' | 'research') {
  const [p] = await db
    .insert(projects)
    .values({ slug: `chg-${RUN}-${projectIds.length}`, name: 'it', kind })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}
const newDoc = async (projectId: string, title = 'd') => {
  const [d] = await db
    .insert(documents)
    .values({ projectId, kind: 'markdown', title, markdownBody: 'x' })
    .returning();
  if (!d) throw new Error('no doc');
  return d;
};
const logFor = (projectId: string) =>
  db.select().from(changeLog).where(eq(changeLog.projectId, projectId)).orderBy(asc(changeLog.id));
const summary = (rows: { entity: string; op: string }[]) => rows.map((r) => `${r.entity}/${r.op}`);

describe.skipIf(!run)('change_log triggers (integration)', () => {
  afterAll(async () => {
    if (projectIds.length) await db.delete(projects).where(inArray(projects.id, projectIds));
    if (projectIds.length) await db.delete(changeLog).where(inArray(changeLog.projectId, projectIds));
    await getSql().end();
  });

  it('logs a course insert with its slug', async () => {
    const c = await newProject('course');
    const rows = await logFor(c.id);
    expect(summary(rows)).toEqual(['course/upsert']);
    expect(rows[0]).toMatchObject({ courseSlug: c.slug, entityId: c.id, projectId: c.id });
  });

  it('never logs research projects or their children', async () => {
    const r = await newProject('research');
    const d = await newDoc(r.id);
    await db.insert(notes).values({ projectId: r.id, title: 'n', slug: 'n' });
    await db.update(documents).set({ title: 'x' }).where(eq(documents.id, d.id));
    expect(await logFor(r.id)).toEqual([]);
  });

  it('logs document insert, update and delete in id order', async () => {
    const c = await newProject('course');
    const d = await newDoc(c.id);
    await db.update(documents).set({ title: 'renamed' }).where(eq(documents.id, d.id));
    await db.delete(documents).where(eq(documents.id, d.id));
    const rows = (await logFor(c.id)).filter((r) => r.entity === 'file');
    expect(summary(rows)).toEqual(['file/upsert', 'file/upsert', 'file/delete']);
    expect(rows.every((r) => r.entityId === d.id)).toBe(true);
  });

  it('skips reader-progress-only updates but logs a pure updatedAt touch', async () => {
    const c = await newProject('course');
    const d = await newDoc(c.id);
    const before = (await logFor(c.id)).length;
    await db
      .update(documents)
      .set({ lastPage: 5, progress: 0.4, readingStatus: 'reading', updatedAt: new Date() })
      .where(eq(documents.id, d.id));
    expect((await logFor(c.id)).length).toBe(before);
    await db
      .update(documents)
      .set({ updatedAt: new Date(Date.now() + 5000) })
      .where(eq(documents.id, d.id));
    expect((await logFor(c.id)).length).toBe(before + 1);
  });

  it('logs session and note inserts', async () => {
    const c = await newProject('course');
    await db.insert(sessions).values({ projectId: c.id, kind: 'lecture', title: 's' });
    await db.insert(notes).values({ projectId: c.id, title: 'n', slug: 'n' });
    const rows = await logFor(c.id);
    expect(summary(rows)).toEqual(['course/upsert', 'session/upsert', 'note/upsert']);
  });

  it('logs nothing for a rolled-back transaction', async () => {
    const c = await newProject('course');
    const before = (await logFor(c.id)).length;
    await db
      .transaction(async (tx) => {
        await tx
          .insert(documents)
          .values({ projectId: c.id, kind: 'markdown', title: 'r', markdownBody: 'x' });
        throw new Error('rollback');
      })
      .catch(() => {});
    expect((await logFor(c.id)).length).toBe(before);
  });

  it('logs exactly one course/delete row when a course with children is deleted', async () => {
    const c = await newProject('course');
    await newDoc(c.id);
    await db.insert(sessions).values({ projectId: c.id, kind: 'lecture', title: 's' });
    await db.insert(notes).values({ projectId: c.id, title: 'n', slug: 'n' });
    const before = (await logFor(c.id)).length;
    await db.delete(projects).where(eq(projects.id, c.id));
    const rows = (await logFor(c.id)).slice(before);
    expect(summary(rows)).toEqual(['course/delete']);
    expect(rows[0]).toMatchObject({ courseSlug: c.slug, entityId: c.id });
  });

  it('logs a course turned non-course as a delete', async () => {
    const c = await newProject('course');
    await db.update(projects).set({ kind: 'research' }).where(eq(projects.id, c.id));
    const rows = await logFor(c.id);
    expect(summary(rows)).toEqual(['course/upsert', 'course/delete']);
    expect(rows[1]?.courseSlug).toBe(c.slug);
  });

  it('assigns ids in commit order, not statement order', async () => {
    const c = await newProject('course');
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let aStarted: () => void = () => {};
    const started = new Promise<void>((r) => {
      aStarted = r;
    });
    const a = db.transaction(async (tx) => {
      await tx.insert(documents).values({ projectId: c.id, kind: 'markdown', title: 'A', markdownBody: 'x' });
      aStarted();
      await gate;
    });
    await started;
    const b = await newDoc(c.id, 'B');
    release();
    await a;
    const rows = (await logFor(c.id)).filter((r) => r.entity === 'file');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.entityId).toBe(b.id);
  });
});
