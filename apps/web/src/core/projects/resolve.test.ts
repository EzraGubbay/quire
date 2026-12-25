import { describe, expect, it, vi } from 'vitest';
import type { Viewer } from '@/core/identity/viewer';
import type { Project } from '@/db/schema';
import {
  canAccessProject,
  type OwnedProjectLookup,
  type ProjectLookup,
  resolveOwnedProject,
  resolveProject,
} from './resolve';

const course = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', slug: 'algo', kind: 'course' } as Project;
const research = { id: '11111111-1111-4111-8111-111111111111', slug: 'kairos', kind: 'research' } as Project;
const all = [course, research];

function fakeLookup() {
  // Case-insensitive, like a Postgres uuid column.
  const byId = vi.fn(async (id: string) => all.find((p) => p.id.toLowerCase() === id.toLowerCase()));
  const bySlug = vi.fn(async (slug: string) => all.find((p) => p.slug === slug));
  const lookup: ProjectLookup = { byId, bySlug };
  return { lookup, byId, bySlug };
}

describe('resolveProject', () => {
  it('resolves a slug through bySlug only', async () => {
    const { lookup, byId, bySlug } = fakeLookup();
    expect(await resolveProject(lookup, 'course', 'algo')).toBe(course);
    expect(await resolveProject(lookup, 'research', 'kairos')).toBe(research);
    expect(bySlug).toHaveBeenCalledTimes(2);
    expect(byId).not.toHaveBeenCalled();
  });

  it('resolves a lower-case UUID through byId only', async () => {
    const { lookup, byId, bySlug } = fakeLookup();
    expect(await resolveProject(lookup, 'course', course.id)).toBe(course);
    expect(byId).toHaveBeenCalledWith(course.id);
    expect(bySlug).not.toHaveBeenCalled();
  });

  it('passes an upper-case UUID to byId unchanged', async () => {
    const byId = vi.fn(async () => course);
    const upper = course.id.toUpperCase();
    expect(await resolveProject({ byId, bySlug: vi.fn() }, 'course', upper)).toBe(course);
    expect(byId).toHaveBeenCalledWith(upper);
  });

  it('answers undefined for the other kind, by slug and by UUID, in both directions', async () => {
    const { lookup } = fakeLookup();
    expect(await resolveProject(lookup, 'course', 'kairos')).toBeUndefined();
    expect(await resolveProject(lookup, 'course', research.id)).toBeUndefined();
    expect(await resolveProject(lookup, 'research', 'algo')).toBeUndefined();
    expect(await resolveProject(lookup, 'research', course.id)).toBeUndefined();
  });

  it('answers undefined for an unknown reference', async () => {
    const { lookup } = fakeLookup();
    expect(await resolveProject(lookup, 'course', 'nope')).toBeUndefined();
    expect(await resolveProject(lookup, 'course', '99999999-9999-4999-8999-999999999999')).toBeUndefined();
  });

  it.each([
    ['one hex digit short', '2222222-2222-4222-8222-222222222222'],
    ['a non-hex digit', '2222222g-2222-4222-8222-222222222222'],
    ['braces', `{${course.id}}`],
    ['a trailing newline', `${course.id}\n`],
    ['empty', ''],
  ])('looks up a malformed id (%s) as a slug, never by id', async (_name, ref) => {
    const { lookup, byId, bySlug } = fakeLookup();
    expect(await resolveProject(lookup, 'course', ref)).toBeUndefined();
    expect(bySlug).toHaveBeenCalledWith(ref);
    expect(byId).not.toHaveBeenCalled();
  });

  it('does not fold the case of a slug', async () => {
    const { lookup, bySlug } = fakeLookup();
    expect(await resolveProject(lookup, 'course', 'Algo')).toBeUndefined();
    expect(bySlug).toHaveBeenCalledWith('Algo');
  });

  it('propagates a lookup failure', async () => {
    const lookup: ProjectLookup = {
      byId: vi.fn(),
      bySlug: vi.fn(async () => {
        throw new Error('db down');
      }),
    };
    await expect(resolveProject(lookup, 'course', 'algo')).rejects.toThrow('db down');
  });
});

const ALICE: Viewer = { userId: 'a1111111-1111-4111-8111-111111111111', role: 'user', via: 'session' };
const BOB: Viewer = { userId: 'b2222222-2222-4222-8222-222222222222', role: 'user', via: 'session' };
const ADMIN: Viewer = { userId: 'ad333333-3333-4333-8333-333333333333', role: 'admin', via: 'session' };

const owned = (n: number, ownerUserId: string | null, kind: Project['kind'] = 'course') =>
  ({ id: `0000000${n}-0000-4000-8000-000000000000`, slug: `p${n}`, kind, ownerUserId }) as Project;
const mine = owned(1, ALICE.userId);
const theirs = owned(2, BOB.userId);
const unowned = owned(3, null);
const ownedAll = [mine, theirs, unowned];

/** Deliberately ignores the viewer: resolveOwnedProject must refuse even when a lookup does not filter. */
const leakyLookup: OwnedProjectLookup = {
  byId: async (_viewer, id) => ownedAll.find((p) => p.id === id),
  bySlug: async (_viewer, slug) => ownedAll.find((p) => p.slug === slug),
};

describe('canAccessProject', () => {
  it('gives each user their own project only', () => {
    expect(canAccessProject(mine, ALICE)).toBe(true);
    expect(canAccessProject(mine, BOB)).toBe(false);
    expect(canAccessProject(theirs, ALICE)).toBe(false);
    expect(canAccessProject(theirs, BOB)).toBe(true);
  });

  it('does not let the admin into a project another user owns', () => {
    expect(canAccessProject(mine, ADMIN)).toBe(false);
  });

  it('gives an unowned project to the admin and never to a user', () => {
    expect(canAccessProject(unowned, ADMIN)).toBe(true);
    expect(canAccessProject(unowned, ALICE)).toBe(false);
    expect(canAccessProject(unowned, BOB)).toBe(false);
  });

  it('narrows to the projects of a restricted key', () => {
    expect(canAccessProject(mine, { ...ALICE, projectIds: [mine.id] })).toBe(true);
    expect(canAccessProject(mine, { ...ALICE, projectIds: [theirs.id] })).toBe(false);
    expect(canAccessProject(mine, { ...ALICE, projectIds: [] })).toBe(false);
    expect(canAccessProject(unowned, { ...ADMIN, projectIds: [mine.id] })).toBe(false);
  });

  it('never widens through the key restriction', () => {
    expect(canAccessProject(theirs, { ...ALICE, projectIds: [theirs.id] })).toBe(false);
    expect(canAccessProject(unowned, { ...ALICE, projectIds: [unowned.id] })).toBe(false);
  });
});

describe('resolveOwnedProject', () => {
  it.each(['slug', 'id'] as const)('answers another user like a missing project (by %s)', async (by) => {
    expect(await resolveOwnedProject(leakyLookup, 'course', mine[by], ALICE)).toBe(mine);
    expect(await resolveOwnedProject(leakyLookup, 'course', theirs[by], ALICE)).toBeUndefined();
    expect(await resolveOwnedProject(leakyLookup, 'course', unowned[by], ALICE)).toBeUndefined();
    expect(await resolveOwnedProject(leakyLookup, 'course', unowned[by], ADMIN)).toBe(unowned);
  });

  it('keeps the kind rule for the owner', async () => {
    expect(await resolveOwnedProject(leakyLookup, 'research', mine.slug, ALICE)).toBeUndefined();
  });

  it('hands the viewer to the lookup', async () => {
    const bySlug = vi.fn(async () => undefined);
    await resolveOwnedProject({ byId: vi.fn(), bySlug }, 'course', 'p1', BOB);
    expect(bySlug).toHaveBeenCalledWith(BOB, 'p1');
  });
});
