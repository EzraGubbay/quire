// @vitest-environment node
// setLearnedThroughAction and the course-details form against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run projects.learned.db.integration
// Every row belongs to a run-unique course and is deleted afterwards; never touches shared singleton rows.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects, sessions } from '@/db/schema';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
// These courses have no owner, which the transitional resolver rule gives to an admin.
vi.mock('@/lib/require-viewer', () => ({
  requireViewer: async () => ({
    userId: '00000000-0000-4000-8000-00000000000a',
    role: 'admin',
    via: 'session',
  }),
}));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const ids: string[] = [];

async function newCourse(label: string) {
  const [p] = await db
    .insert(projects)
    .values({
      slug: `learned-${RUN}-${label}`,
      name: `Learned ${label}`,
      kind: 'course',
      meta: {
        type: 'theoretical',
        code: 'X-101',
        semester: 'Fall',
        links: [{ label: 'Site', url: 'https://example.com/' }],
      },
    })
    .returning();
  if (!p) throw new Error('no project');
  ids.push(p.id);
  return p;
}
const metaOf = async (id: string) => {
  const [p] = await db.select().from(projects).where(eq(projects.id, id));
  return p?.meta;
};

describe.skipIf(!run)('learned-through marker (integration)', () => {
  afterAll(async () => {
    for (const id of ids) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('merges the marker into meta without touching other fields, per kind, and clears with null', async () => {
    const { setLearnedThroughAction } = await import('./projects');
    const c = await newCourse('merge');
    expect(await setLearnedThroughAction(c.slug, 'lecture', 2)).toEqual({ ok: true });
    expect(await metaOf(c.id)).toMatchObject({
      type: 'theoretical',
      code: 'X-101',
      semester: 'Fall',
      links: [{ label: 'Site', url: 'https://example.com/' }],
      learnedThrough: { lecture: 2, recitation: null },
    });
    await setLearnedThroughAction(c.slug, 'recitation', 5);
    expect((await metaOf(c.id))?.learnedThrough).toEqual({ lecture: 2, recitation: 5 });
    await setLearnedThroughAction(c.slug, 'lecture', null);
    expect((await metaOf(c.id))?.learnedThrough).toEqual({ lecture: null, recitation: 5 });
  });

  it('rejects bad input and non-courses', async () => {
    const { setLearnedThroughAction } = await import('./projects');
    const c = await newCourse('bad');
    expect(await setLearnedThroughAction(c.slug, 'lecture', -1)).toHaveProperty('error');
    expect(await setLearnedThroughAction(c.slug, 'lecture', 1.5)).toHaveProperty('error');
    expect(await setLearnedThroughAction(`missing-${RUN}`, 'lecture', 1)).toHaveProperty('error');
    expect((await metaOf(c.id))?.learnedThrough).toBeUndefined();
  });

  it('saving the course-details form keeps the marker', async () => {
    const { setLearnedThroughAction, updateCourseMetaAction } = await import('./projects');
    const c = await newCourse('form');
    await setLearnedThroughAction(c.slug, 'lecture', 4);
    const fd = new FormData();
    fd.set('id', c.id);
    fd.set('name', 'Renamed');
    fd.set('type', 'theoretical');
    fd.set('code', 'X-202');
    fd.set('semester', 'Spring');
    fd.set('links', '');
    expect(await updateCourseMetaAction({}, fd)).toEqual({ ok: true });
    expect(await metaOf(c.id)).toMatchObject({
      code: 'X-202',
      semester: 'Spring',
      links: [],
      learnedThrough: { lecture: 4, recitation: null },
    });
  });

  it('learnedSessions returns sessions up to the marker per kind', async () => {
    const { setLearnedThroughAction } = await import('./projects');
    const { learnedSessions } = await import('@/lib/sessions');
    const c = await newCourse('sessions');
    await db.insert(sessions).values([
      { projectId: c.id, kind: 'lecture', number: 1, title: '' },
      { projectId: c.id, kind: 'lecture', number: 2, title: '' },
      { projectId: c.id, kind: 'lecture', number: 3, title: '' },
      { projectId: c.id, kind: 'recitation', number: 1, title: '' },
      { projectId: c.id, kind: 'recitation', number: 2, title: '' },
    ]);
    const key = (s: { kind: string; number: number }) => `${s.kind[0]}${s.number}`;
    expect((await learnedSessions(c.id)).map(key).sort()).toEqual(['l1', 'l2', 'l3', 'r1', 'r2']);
    await setLearnedThroughAction(c.slug, 'lecture', 2);
    expect((await learnedSessions(c.id)).map(key).sort()).toEqual(['l1', 'l2', 'r1', 'r2']);
    await setLearnedThroughAction(c.slug, 'recitation', 1);
    expect((await learnedSessions(c.id)).map(key).sort()).toEqual(['l1', 'l2', 'r1']);
  });
});
