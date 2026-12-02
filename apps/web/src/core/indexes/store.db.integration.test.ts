// @vitest-environment node
// The course index store against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { courseIndexes, projects } from '@/db/schema';
import { getCourseIndex, listCourseIndexes, type PutIndexInput, putCourseIndex } from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newProject() {
  const [p] = await db
    .insert(projects)
    .values({ slug: `idx-store-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p.id;
}

const cards = (title: string) => ({ cards: [{ unit: 1, title, cue: 'Cue?', body: 'Body' }] });
const put = (over: Partial<PutIndexInput> = {}): PutIndexInput => ({
  key: 'alpha',
  kind: 'cards',
  title: 'Alpha',
  data: cards('Beta'),
  draft: true,
  ...over,
});
const actor = { login: null };

async function stored(projectId: string, key = 'alpha') {
  const [row] = await db.select().from(courseIndexes).where(eq(courseIndexes.projectId, projectId));
  expect(row?.key).toBe(key);
  return row;
}

describe.skipIf(!run)('course index store (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('creates, and an identical re-put is unchanged with the same revision and updated_at', async () => {
    const p = await newProject();
    const a = await putCourseIndex(db, p, put(), actor);
    expect(a.status).toBe('created');
    const before = await stored(p);
    const b = await putCourseIndex(db, p, put(), actor);
    expect(b.status).toBe('unchanged');
    const after = await stored(p);
    expect(after?.revision).toBe(1);
    expect(after?.updatedAt).toEqual(before?.updatedAt);
  });

  it('replaces a draft without a revision and bumps it', async () => {
    const p = await newProject();
    await putCourseIndex(db, p, put(), actor);
    const r = await putCourseIndex(db, p, put({ data: cards('Gamma') }), actor);
    expect(r.status).toBe('replaced');
    if (r.status === 'replaced') expect(r.index.revision).toBe(2);
    const got = await getCourseIndex(db, p, 'alpha');
    expect(got?.kind === 'cards' && got.data.cards[0]?.title).toBe('Gamma');
  });

  it('does not replace a corrected index without a revision', async () => {
    const p = await newProject();
    await putCourseIndex(db, p, put(), actor);
    await db.update(courseIndexes).set({ draft: false }).where(eq(courseIndexes.projectId, p));
    const r = await putCourseIndex(db, p, put({ data: cards('Gamma') }), actor);
    expect(r).toEqual({ status: 'conflict', reason: 'corrected' });
    expect((await stored(p))?.revision).toBe(1);
  });

  it('gives stale for a wrong revision and replaced for the matching one', async () => {
    const p = await newProject();
    await putCourseIndex(db, p, put(), actor);
    await db.update(courseIndexes).set({ draft: false }).where(eq(courseIndexes.projectId, p));
    const stale = await putCourseIndex(db, p, put({ data: cards('Gamma'), revision: 7 }), actor);
    expect(stale).toEqual({ status: 'conflict', reason: 'stale' });
    const ok = await putCourseIndex(db, p, put({ data: cards('Gamma'), revision: 1 }), actor);
    expect(ok.status).toBe('replaced');
    if (ok.status === 'replaced') {
      expect(ok.index.revision).toBe(2);
      expect(ok.index.draft).toBe(true);
    }
  });

  it('gives not-found for a revision on a missing key and writes nothing', async () => {
    const p = await newProject();
    const r = await putCourseIndex(db, p, put({ revision: 1 }), actor);
    expect(r).toEqual({ status: 'conflict', reason: 'not-found' });
    expect(await listCourseIndexes(db, p)).toEqual([]);
  });

  it('gives invalid and no row for bad data, key or title', async () => {
    const p = await newProject();
    const bad = await putCourseIndex(db, p, put({ data: { cards: [{ unit: 1, title: 'x' }] } }), actor);
    expect(bad.status).toBe('invalid');
    if (bad.status === 'invalid') expect(bad.issues.length).toBeGreaterThan(0);
    expect((await putCourseIndex(db, p, put({ key: 'Bad Key' }), actor)).status).toBe('invalid');
    expect((await putCourseIndex(db, p, put({ title: '  ' }), actor)).status).toBe('invalid');
    expect(await listCourseIndexes(db, p)).toEqual([]);
  });

  it('stores actor_login, null included', async () => {
    const p = await newProject();
    await putCourseIndex(db, p, put({ key: 'one' }), { login: 'someone' });
    await putCourseIndex(db, p, put({ key: 'two' }), { login: null });
    const rows = await db
      .select()
      .from(courseIndexes)
      .where(eq(courseIndexes.projectId, p))
      .orderBy(courseIndexes.key);
    expect(rows.map((r) => [r.key, r.actorLogin])).toEqual([
      ['one', 'someone'],
      ['two', null],
    ]);
    const r = await putCourseIndex(db, p, put({ key: 'one', data: cards('Gamma') }), { login: null });
    expect(r.status === 'replaced' && r.index.actorLogin).toBeNull();
  });

  it('allows the kind to change on replace', async () => {
    const p = await newProject();
    await putCourseIndex(db, p, put(), actor);
    const matrix = {
      rows: [{ id: 'r1', label: 'Alpha', unit: 1 }],
      cols: [{ id: 'c1', label: 'Beta' }],
      cells: [],
    };
    const r = await putCourseIndex(db, p, put({ kind: 'matrix', data: matrix }), actor);
    expect(r.status).toBe('replaced');
    const got = await getCourseIndex(db, p, 'alpha');
    expect(got?.kind).toBe('matrix');
  });

  it('lists by key without data, and gets a typed index', async () => {
    const p = await newProject();
    await putCourseIndex(db, p, put({ key: 'b-two' }), actor);
    await putCourseIndex(db, p, put({ key: 'a-one' }), actor);
    const list = await listCourseIndexes(db, p);
    expect(list.map((i) => i.key)).toEqual(['a-one', 'b-two']);
    expect(Object.keys(list[0] ?? {}).sort()).toEqual([
      'draft',
      'key',
      'kind',
      'revision',
      'title',
      'updatedAt',
    ]);
    expect(await getCourseIndex(db, p, 'missing')).toBeUndefined();
    const got = await getCourseIndex(db, p, 'a-one');
    expect(got?.kind).toBe('cards');
    expect(got?.projectId).toBe(p);
  });

  it('two concurrent replaces with the same revision: one replaced, one stale', async () => {
    const p = await newProject();
    await putCourseIndex(db, p, put(), actor);
    await db.update(courseIndexes).set({ draft: false }).where(eq(courseIndexes.projectId, p));
    const res = await Promise.all([
      putCourseIndex(db, p, put({ data: cards('Gamma'), revision: 1 }), actor),
      putCourseIndex(db, p, put({ data: cards('Delta'), revision: 1 }), actor),
    ]);
    const outcomes = res.map((r) => (r.status === 'conflict' ? r.reason : r.status)).sort();
    expect(outcomes).toEqual(['replaced', 'stale']);
    expect((await stored(p))?.revision).toBe(2);
  });

  it('two concurrent creates of one key: exactly one created and one row', async () => {
    const p = await newProject();
    const res = await Promise.all([
      putCourseIndex(db, p, put({ data: cards('Gamma') }), actor),
      putCourseIndex(db, p, put({ data: cards('Delta') }), actor),
    ]);
    const outcomes = res.map((r) => (r.status === 'conflict' ? r.reason : r.status));
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
    expect(outcomes.filter((o) => o !== 'created').every((o) => o === 'raced' || o === 'replaced')).toBe(
      true,
    );
    expect(await listCourseIndexes(db, p)).toHaveLength(1);
  });
});
