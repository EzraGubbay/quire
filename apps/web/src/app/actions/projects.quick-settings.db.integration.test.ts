// @vitest-environment node
// setQuickTestSettingsAction and the course-details form against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run projects.quick-settings.db.integration
// Every row belongs to a run-unique project and is deleted afterwards; never touches shared singleton rows.
import { randomUUID } from 'node:crypto';
import { classifyFormatOf } from '@quire/shared';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects } from '@/db/schema';
import { projectMeta } from '@/lib/projects';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
// These projects have no owner, which the transitional resolver rule gives to an admin.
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

async function newProject(label: string, kind: 'course' | 'research' = 'course') {
  const [p] = await db
    .insert(projects)
    .values({
      slug: `qset-${RUN}-${label}`,
      name: `Quick settings ${label}`,
      kind,
      meta: {
        type: 'theoretical',
        code: 'X-101',
        semester: 'Fall',
        links: [{ label: 'Site', url: 'https://example.com/' }],
        learnedThrough: { lecture: 3, recitation: null },
      },
    })
    .returning();
  if (!p) throw new Error('no project');
  ids.push(p.id);
  return p;
}
const rowOf = async (id: string) => {
  const [p] = await db.select().from(projects).where(eq(projects.id, id));
  if (!p) throw new Error('missing row');
  return p;
};

describe.skipIf(!run)('quick-test settings (integration)', () => {
  afterAll(async () => {
    for (const id of ids) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('merges a set without touching type, code, links or learnedThrough; null clears the key', async () => {
    const { setQuickTestSettingsAction } = await import('./projects');
    const c = await newProject('merge');
    expect(await setQuickTestSettingsAction(c.slug, { classifyFormat: 'design' })).toEqual({ ok: true });
    expect((await rowOf(c.id)).meta).toMatchObject({
      type: 'theoretical',
      code: 'X-101',
      semester: 'Fall',
      links: [{ label: 'Site', url: 'https://example.com/' }],
      learnedThrough: { lecture: 3, recitation: null },
      classifyFormat: 'design',
    });
    expect(await setQuickTestSettingsAction(c.slug, { classifyFormat: null })).toEqual({ ok: true });
    const meta = (await rowOf(c.id)).meta as Record<string, unknown>;
    expect('classifyFormat' in meta).toBe(false);
    expect(meta.code).toBe('X-101');
  });

  it('round-trips gradingMode and leaves classifyFormat alone', async () => {
    const { setQuickTestSettingsAction } = await import('./projects');
    const c = await newProject('grading');
    await setQuickTestSettingsAction(c.slug, { classifyFormat: 'true-false-reason' });
    await setQuickTestSettingsAction(c.slug, { gradingMode: 'chat' });
    expect((await rowOf(c.id)).meta).toMatchObject({
      classifyFormat: 'true-false-reason',
      gradingMode: 'chat',
    });
    await setQuickTestSettingsAction(c.slug, { gradingMode: 'in-app' });
    expect((await rowOf(c.id)).meta).toMatchObject({ gradingMode: 'in-app' });
  });

  it('rejects invalid input, unknown keys, an empty patch, research projects and missing slugs with nothing written', async () => {
    const { setQuickTestSettingsAction } = await import('./projects');
    const c = await newProject('bad');
    const r = await newProject('research', 'research');
    const before = (await rowOf(c.id)).meta;
    expect(await setQuickTestSettingsAction(c.slug, { classifyFormat: 'nope' })).toHaveProperty('error');
    expect(await setQuickTestSettingsAction(c.slug, { gradingMode: 'nope' })).toHaveProperty('error');
    expect(await setQuickTestSettingsAction(c.slug, { gradingMode: null })).toHaveProperty('error');
    expect(await setQuickTestSettingsAction(c.slug, { type: 'mixed' })).toHaveProperty('error');
    expect(await setQuickTestSettingsAction(c.slug, {})).toHaveProperty('error');
    expect(await setQuickTestSettingsAction(c.slug, null)).toHaveProperty('error');
    expect((await rowOf(c.id)).meta).toEqual(before);
    const rBefore = (await rowOf(r.id)).meta;
    expect(await setQuickTestSettingsAction(r.slug, { gradingMode: 'chat' })).toEqual({
      error: 'Course not found',
    });
    expect((await rowOf(r.id)).meta).toEqual(rBefore);
    expect(await setQuickTestSettingsAction(`missing-${RUN}`, { gradingMode: 'chat' })).toEqual({
      error: 'Course not found',
    });
  });

  it('saving the course-details form keeps both settings', async () => {
    const { setQuickTestSettingsAction, updateCourseMetaAction } = await import('./projects');
    const c = await newProject('form');
    await setQuickTestSettingsAction(c.slug, { classifyFormat: 'design', gradingMode: 'chat' });
    const fd = new FormData();
    fd.set('id', c.id);
    fd.set('name', 'Renamed');
    fd.set('type', 'practical');
    fd.set('code', 'X-202');
    fd.set('semester', 'Spring');
    fd.set('links', '');
    expect(await updateCourseMetaAction({}, fd)).toEqual({ ok: true });
    expect((await rowOf(c.id)).meta).toMatchObject({
      type: 'practical',
      code: 'X-202',
      classifyFormat: 'design',
      gradingMode: 'chat',
      learnedThrough: { lecture: 3, recitation: null },
    });
  });

  it('classifyFormatOf reflects the override and falls back to the course type', async () => {
    const { setQuickTestSettingsAction } = await import('./projects');
    const c = await newProject('of');
    expect(classifyFormatOf(projectMeta(await rowOf(c.id)))).toBe('prove-refute-open');
    await setQuickTestSettingsAction(c.slug, { classifyFormat: 'true-false-reason' });
    expect(classifyFormatOf(projectMeta(await rowOf(c.id)))).toBe('true-false-reason');
    await setQuickTestSettingsAction(c.slug, { classifyFormat: null });
    expect(classifyFormatOf(projectMeta(await rowOf(c.id)))).toBe('prove-refute-open');
  });
});
