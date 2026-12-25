// @vitest-environment node
// Two users against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to run-unique users or slugs and is deleted afterwards; never truncates.
import { randomUUID } from 'node:crypto';
import type { CourseCreate } from '@quire/shared';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Viewer } from '@/core/identity/viewer';
import { resolveOwnedProject } from '@/core/projects/resolve';
import { db, getSql } from '@/db/client';
import { type Project, projects, users } from '@/db/schema';
import {
  createCourse,
  createProject,
  getOwnedProjectById,
  getOwnedProjectBySlug,
  getProjectByIdInternal,
  listOwnedProjects,
} from './projects';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const lookup = { byId: getOwnedProjectById, bySlug: getOwnedProjectBySlug };

let alice: Viewer;
let bob: Viewer;
/** A viewer with the admin role. It needs no users row to read, so none is created here. */
const admin: Viewer = { userId: randomUUID(), role: 'admin', via: 'session' };
let aliceCourse: Project;
let aliceResearch: Project;
let bobCourse: Project;
let unowned: Project;
const projectIds: string[] = [];

async function newUser(): Promise<Viewer> {
  const [row] = await db
    .insert(users)
    .values({ displayName: `owned-${RUN}` })
    .returning();
  if (!row) throw new Error('no user');
  return { userId: row.id, role: 'user', via: 'session' };
}

const course = (name: string): CourseCreate => ({
  name: `${name} ${RUN}`,
  description: '',
  type: 'mixed',
  code: '',
  semester: '',
  links: [],
});

const idsFor = async (viewer: Viewer, opts?: Parameters<typeof listOwnedProjects>[1]) =>
  (await listOwnedProjects(viewer, opts))
    .map((p) => p.id)
    .filter((id) => projectIds.includes(id))
    .sort();
const ids = (...list: Project[]) => list.map((p) => p.id).sort();

describe.skipIf(!run)('viewer-bound projects (integration)', () => {
  beforeAll(async () => {
    alice = await newUser();
    bob = await newUser();
    aliceCourse = await createCourse(course('Alice course'), alice.userId);
    aliceResearch = await createProject({ name: `Alice research ${RUN}`, description: '' }, alice.userId);
    bobCourse = await createCourse(course('Bob course'), bob.userId);
    const [row] = await db
      .insert(projects)
      .values({ slug: `unowned-${RUN}`, name: 'it', kind: 'course' })
      .returning();
    if (!row) throw new Error('no project');
    unowned = row;
    projectIds.push(aliceCourse.id, aliceResearch.id, bobCourse.id, unowned.id);
  });

  afterAll(async () => {
    await db.delete(projects).where(inArray(projects.id, projectIds));
    await db.delete(users).where(inArray(users.id, [alice.userId, bob.userId]));
    await getSql().end();
  });

  it('records the creator as owner', () => {
    expect(aliceCourse.ownerUserId).toBe(alice.userId);
    expect(aliceResearch.ownerUserId).toBe(alice.userId);
    expect(bobCourse.ownerUserId).toBe(bob.userId);
  });

  it('resolves a user their own project by slug and by id', async () => {
    expect((await getOwnedProjectBySlug(alice, aliceCourse.slug))?.id).toBe(aliceCourse.id);
    expect((await getOwnedProjectById(alice, aliceCourse.id))?.id).toBe(aliceCourse.id);
  });

  it('answers another user’s project like a missing one', async () => {
    for (const [viewer, target] of [
      [alice, bobCourse],
      [bob, aliceCourse],
      [bob, aliceResearch],
      [admin, aliceCourse],
    ] as const) {
      expect(await getOwnedProjectBySlug(viewer, target.slug)).toBeUndefined();
      expect(await getOwnedProjectById(viewer, target.id)).toBeUndefined();
      expect(await resolveOwnedProject(lookup, target.kind, target.slug, viewer)).toBeUndefined();
      expect(await resolveOwnedProject(lookup, target.kind, target.id, viewer)).toBeUndefined();
    }
    expect(await getOwnedProjectBySlug(alice, `missing-${RUN}`)).toBeUndefined();
  });

  it('shows an unowned project to the admin and never to a user', async () => {
    expect((await getOwnedProjectBySlug(admin, unowned.slug))?.id).toBe(unowned.id);
    expect((await getOwnedProjectById(admin, unowned.id))?.id).toBe(unowned.id);
    for (const viewer of [alice, bob]) {
      expect(await getOwnedProjectBySlug(viewer, unowned.slug)).toBeUndefined();
      expect(await getOwnedProjectById(viewer, unowned.id)).toBeUndefined();
    }
  });

  it('lists each user their own projects only', async () => {
    expect(await idsFor(alice)).toEqual(ids(aliceCourse, aliceResearch));
    expect(await idsFor(alice, { kind: 'research' })).toEqual(ids(aliceResearch));
    expect(await idsFor(bob)).toEqual(ids(bobCourse));
    expect(await idsFor(admin)).toEqual(ids(unowned));
    expect(await idsFor(alice, { status: 'archived' })).toEqual([]);
  });

  it('honours a key project restriction without widening access', async () => {
    const restricted: Viewer = { ...alice, projectIds: [aliceCourse.id, bobCourse.id, unowned.id] };
    expect(await idsFor(restricted)).toEqual(ids(aliceCourse));
    expect(await getOwnedProjectById(restricted, aliceResearch.id)).toBeUndefined();
    expect(await getOwnedProjectBySlug(restricted, aliceResearch.slug)).toBeUndefined();
    expect(await getOwnedProjectById(restricted, bobCourse.id)).toBeUndefined();
    expect(await idsFor({ ...alice, projectIds: [] })).toEqual([]);
    expect(await idsFor({ ...admin, projectIds: [bobCourse.id] })).toEqual([]);
  });

  it('loads any project by id for internal callers', async () => {
    expect((await getProjectByIdInternal(bobCourse.id))?.id).toBe(bobCourse.id);
    expect(await getProjectByIdInternal(randomUUID())).toBeUndefined();
  });
});
