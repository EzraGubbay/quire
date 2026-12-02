// @vitest-environment node
// The course index store against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { courseIndexes, projects } from '@/db/schema';
import {
  acceptCourseIndex,
  type EditChange,
  editCourseIndex,
  getCourseIndex,
  listCourseIndexes,
  type PutIndexInput,
  putCourseIndex,
} from './store';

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
  describe('in-app edit and accept', () => {
    const two = (a: string, b: string) => ({
      cards: [
        { unit: 1, title: a, cue: 'Cue?', body: 'Body' },
        { unit: 2, title: b, cue: 'Cue?', body: 'Body' },
      ],
    });
    type Card = { title: string };
    const titles = (row: { data: unknown } | undefined) =>
      ((row?.data ?? { cards: [] }) as { cards: Card[] }).cards.map((c) => c.title);
    const setTitle =
      (i: number, title: string, onlyIfBase?: string) =>
      (cur: { data: unknown }): EditChange<string> => {
        const data = structuredClone(cur.data) as { cards: Card[] };
        const card = data.cards[i];
        if (!card) return { ok: false, refusal: 'no-card' };
        if (onlyIfBase !== undefined && card.title !== onlyIfBase)
          return { ok: false, refusal: 'entry-changed' };
        card.title = title;
        return { ok: true, title: 'Alpha', data };
      };
    const seed = async (draft: boolean, data: unknown = two('One', 'Two')) => {
      const p = await newProject();
      await putCourseIndex(db, p, put({ data }), actor);
      if (!draft) await db.update(courseIndexes).set({ draft: false }).where(eq(courseIndexes.projectId, p));
      return p;
    };

    it('an edit on a draft saves: draft false, revision 2, actor stored', async () => {
      const p = await seed(true);
      const r = await editCourseIndex(db, p, 'alpha', setTitle(0, 'Edited'), { login: 'ada' });
      expect(r.status).toBe('saved');
      const row = await stored(p);
      expect(row?.draft).toBe(false);
      expect(row?.revision).toBe(2);
      expect(row?.actorLogin).toBe('ada');
      expect(row?.kind).toBe('cards');
      expect(titles(row)).toEqual(['Edited', 'Two']);
    });

    it('identical data on a draft saves, which accepts it', async () => {
      const p = await seed(true);
      const r = await editCourseIndex(db, p, 'alpha', setTitle(0, 'One'), { login: 'ada' });
      expect(r.status).toBe('saved');
      const row = await stored(p);
      expect(row?.draft).toBe(false);
      expect(row?.revision).toBe(2);
    });

    it('identical data on an accepted index is unchanged: no write, same updated_at', async () => {
      const p = await seed(false);
      const before = await stored(p);
      const r = await editCourseIndex(db, p, 'alpha', setTitle(0, 'One'), { login: 'ada' });
      expect(r.status).toBe('unchanged');
      const after = await stored(p);
      expect(after?.revision).toBe(1);
      expect(after?.updatedAt).toEqual(before?.updatedAt);
      expect(after?.actorLogin).toBe(before?.actorLogin);
    });

    it('a refused change writes nothing', async () => {
      const p = await seed(true);
      const before = await stored(p);
      const r = await editCourseIndex(db, p, 'alpha', setTitle(0, 'X', 'Not it'), actor);
      expect(r).toEqual({ status: 'refused', refusal: 'entry-changed' });
      expect(await stored(p)).toEqual(before);
    });

    it('invalid data writes nothing', async () => {
      const p = await seed(true);
      const before = await stored(p);
      const r = await editCourseIndex(db, p, 'alpha', setTitle(0, ''), actor);
      expect(r.status).toBe('invalid');
      expect(await stored(p)).toEqual(before);
    });

    it('a missing key is not-found and the callback is not called', async () => {
      const p = await seed(true);
      let called = false;
      const r = await editCourseIndex(
        db,
        p,
        'nope',
        () => {
          called = true;
          return { ok: false, refusal: 'x' };
        },
        actor,
      );
      expect(r).toEqual({ status: 'conflict', reason: 'not-found' });
      expect(called).toBe(false);
    });

    it('two concurrent edits to different entries both save: revision + 2, both changes present', async () => {
      const p = await seed(false);
      const res = await Promise.all([
        editCourseIndex(db, p, 'alpha', setTitle(0, 'First'), actor),
        editCourseIndex(db, p, 'alpha', setTitle(1, 'Second'), actor),
      ]);
      expect(res.map((r) => r.status)).toEqual(['saved', 'saved']);
      const row = await stored(p);
      expect(row?.revision).toBe(3);
      expect(titles(row)).toEqual(['First', 'Second']);
    });

    it('two concurrent edits to one entry with the same base: one saved, one entry-changed', async () => {
      const p = await seed(false);
      const res = await Promise.all([
        editCourseIndex(db, p, 'alpha', setTitle(0, 'First', 'One'), actor),
        editCourseIndex(db, p, 'alpha', setTitle(0, 'Second', 'One'), actor),
      ]);
      const outcomes = res.map((r) => (r.status === 'refused' ? r.refusal : r.status)).sort();
      expect(outcomes).toEqual(['entry-changed', 'saved']);
      expect((await stored(p))?.revision).toBe(2);
    });

    it('accept: accepted, then unchanged', async () => {
      const p = await seed(true);
      const a = await acceptCourseIndex(db, p, 'alpha', 1, { login: 'ada' });
      expect(a.status).toBe('accepted');
      const row = await stored(p);
      expect(row?.draft).toBe(false);
      expect(row?.revision).toBe(2);
      expect(row?.actorLogin).toBe('ada');
      const again = await acceptCourseIndex(db, p, 'alpha', 1, { login: 'ada' });
      expect(again.status).toBe('unchanged');
      expect((await stored(p))?.revision).toBe(2);
    });

    it('accept: a stale revision and a missing key are conflicts and write nothing', async () => {
      const p = await seed(true);
      const before = await stored(p);
      expect(await acceptCourseIndex(db, p, 'alpha', 7, actor)).toEqual({
        status: 'conflict',
        reason: 'stale',
      });
      expect(await acceptCourseIndex(db, p, 'nope', 1, actor)).toEqual({
        status: 'conflict',
        reason: 'not-found',
      });
      expect(await stored(p)).toEqual(before);
    });

    it('after an accept, a put without a revision is corrected; with the revision it makes a draft again', async () => {
      const p = await seed(true);
      await acceptCourseIndex(db, p, 'alpha', 1, actor);
      const blind = await putCourseIndex(db, p, put({ data: cards('Zed') }), actor);
      expect(blind).toEqual({ status: 'conflict', reason: 'corrected' });
      const ok = await putCourseIndex(db, p, put({ data: cards('Zed'), revision: 2 }), actor);
      expect(ok.status).toBe('replaced');
      const row = await stored(p);
      expect(row?.draft).toBe(true);
      expect(row?.revision).toBe(3);
    });
  });
});
