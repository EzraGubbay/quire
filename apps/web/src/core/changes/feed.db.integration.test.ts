// @vitest-environment node
// readChanges against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run src/core/changes
// The table is shared: every assertion filters by this run's own project ids, and rows are removed afterwards.
import { randomUUID } from 'node:crypto';
import { inArray, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { documents, projects } from '@/db/schema';
import { type ChangeRow, parseCursor, readChanges } from './feed';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newCourse() {
  const [p] = await db
    .insert(projects)
    .values({ slug: `feed-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}
const addDoc = (projectId: string) =>
  db.insert(documents).values({ projectId, kind: 'markdown', title: 'd', markdownBody: 'x' });
const mine = (rows: ChangeRow[]) => rows.filter((r) => projectIds.includes(r.courseId));

describe.skipIf(!run)('readChanges (integration)', () => {
  afterAll(async () => {
    if (projectIds.length) {
      await db.delete(projects).where(inArray(projects.id, projectIds));
    }
    await getSql().end();
  });

  it('without since: resets with an empty page and a head cursor', async () => {
    const r = await readChanges(db, { limit: 10 });
    expect(r).toMatchObject({ reset: true, changes: [], hasMore: false });
    expect(parseCursor(r.next)).not.toBeNull();
  });

  it('returns writes after the cursor in order', async () => {
    const head = await readChanges(db, { limit: 10 });
    const since = parseCursor(head.next);
    const c = await newCourse();
    await addDoc(c.id);
    const r = await readChanges(db, { since: since ?? undefined, limit: 1000 });
    expect(r.reset).toBe(false);
    const own = mine(r.changes);
    expect(own.map((x) => `${x.entity}/${x.op}`)).toEqual(['course/upsert', 'file/upsert']);
    expect(own[0]).toMatchObject({ courseSlug: c.slug, courseId: c.id, entityId: c.id });
    expect(own[0]?.seq).toBeLessThan(own[1]?.seq ?? 0);
    expect(parseCursor(r.next)?.id).toBe(r.changes.at(-1)?.seq);
  });

  it('pages with limit 1 and reports hasMore until drained', async () => {
    const head = await readChanges(db, { limit: 10 });
    let since = parseCursor(head.next) ?? undefined;
    const c = await newCourse();
    await addDoc(c.id);
    await addDoc(c.id);
    const seen: ChangeRow[] = [];
    for (let i = 0; i < 1000; i++) {
      const r = await readChanges(db, { since, limit: 1 });
      expect(r.reset).toBe(false);
      seen.push(...r.changes);
      since = parseCursor(r.next) ?? undefined;
      if (!r.hasMore) break;
    }
    expect(mine(seen).filter((x) => x.courseId === c.id)).toHaveLength(3);
  });

  it('returns rows in strictly ascending id order', async () => {
    const head = await readChanges(db, { limit: 10 });
    const since = parseCursor(head.next) ?? undefined;
    const c = await newCourse();
    await addDoc(c.id);
    await addDoc(c.id);
    await addDoc(c.id);
    const r = await readChanges(db, { since, limit: 1000 });
    const seqs = r.changes.map((x) => x.seq);
    expect(seqs.length).toBeGreaterThanOrEqual(4);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('hasMore is false at exactly limit rows and true at limit + 1', async () => {
    const head = await readChanges(db, { limit: 10 });
    const since = parseCursor(head.next) ?? undefined;
    const c = await newCourse();
    await addDoc(c.id);
    await addDoc(c.id);
    // Other test files write to the shared table, so retry until three reads agree on the row count.
    for (let attempt = 0; attempt < 20; attempt++) {
      const total = (await readChanges(db, { since, limit: 1000 })).changes.length;
      expect(total).toBeGreaterThanOrEqual(3);
      const exact = await readChanges(db, { since, limit: total });
      const short = await readChanges(db, { since, limit: total - 1 });
      const again = (await readChanges(db, { since, limit: 1000 })).changes.length;
      if (again !== total || exact.changes.length !== total) continue;
      expect(exact.hasMore).toBe(false);
      expect(short.hasMore).toBe(true);
      expect(short.changes).toHaveLength(total - 1);
      return;
    }
    throw new Error('change_log never settled');
  });

  it('resets on a foreign epoch and on a cursor ahead of the head', async () => {
    const head = await readChanges(db, { limit: 10 });
    const cur = parseCursor(head.next);
    expect(cur).not.toBeNull();
    if (!cur) return;
    expect((await readChanges(db, { since: { epoch: cur.epoch + 1, id: cur.id }, limit: 10 })).reset).toBe(
      true,
    );
    const ahead = await readChanges(db, { since: { epoch: cur.epoch, id: cur.id + 1_000_000 }, limit: 10 });
    expect(ahead).toMatchObject({ reset: true, changes: [] });
  });

  it('mixes the cluster system identifier into the epoch and resets a legacy oid-only cursor', async () => {
    const [o] = await db.execute<{ oid: string }>(
      sql`select 'public.change_log'::regclass::oid::text as oid`,
    );
    const legacy = Number(o?.oid);
    const head = await readChanges(db, { limit: 10 });
    const cur = parseCursor(head.next);
    expect(cur).not.toBeNull();
    if (!cur) return;
    expect(cur.epoch).toBeLessThanOrEqual(2147483647);
    expect(cur.epoch).not.toBe(legacy);
    const old = await readChanges(db, { since: { epoch: legacy, id: cur.id }, limit: 10 });
    expect(old).toMatchObject({ reset: true, changes: [] });
  });
});
