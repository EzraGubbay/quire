// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  enqueueProjectExtractions: vi.fn(),
  cancelQueuedExtractions: vi.fn(),
  getOwnedProjectBySlug: vi.fn(),
  listProjects: vi.fn(),
  revalidatePath: vi.fn(),
  requireViewer: vi.fn(),
}));

process.env.AUTH_MODE = 'github';
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/cache', () => ({ revalidatePath: h.revalidatePath }));
vi.mock('@/db/client', () => ({ db: { marker: 'db' } }));
vi.mock('@/core/extraction/enqueue', () => ({
  enqueueProjectExtractions: h.enqueueProjectExtractions,
  cancelQueuedExtractions: h.cancelQueuedExtractions,
}));
vi.mock('@/lib/mcp/content', () => ({ MAX_ON_THE_FLY_BYTES: 123 }));
vi.mock('@/lib/projects', () => ({
  getOwnedProjectBySlug: h.getOwnedProjectBySlug,
  listProjects: h.listProjects,
  projectBase: (p: { slug: string }) => `/c/${p.slug}`,
}));
vi.mock('@/lib/require-viewer', () => ({ requireViewer: h.requireViewer }));

const user = { userId: 'u1', role: 'user', via: 'session' };
const admin = { userId: 'admin-1', role: 'admin', via: 'session' };

const course = { id: 'p1', slug: 'algo', kind: 'course' };
const counts = { queued: 1, alreadyQueued: 0, upToDate: 2, ineligible: 3 };

describe('extraction actions without a session', () => {
  beforeEach(() => vi.clearAllMocks());
  it('reject with UnauthorizedError and touch nothing', async () => {
    const a = await import('./extraction');
    const { UnauthorizedError } = await import('@/lib/require-session');
    h.requireViewer.mockRejectedValue(new UnauthorizedError());
    await expect(a.reextractCourseAction('algo')).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(a.reextractAllCoursesAction()).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(a.cancelQueuedExtractionsAction()).rejects.toBeInstanceOf(UnauthorizedError);
    expect(h.getOwnedProjectBySlug).not.toHaveBeenCalled();
    expect(h.listProjects).not.toHaveBeenCalled();
    expect(h.enqueueProjectExtractions).not.toHaveBeenCalled();
    expect(h.cancelQueuedExtractions).not.toHaveBeenCalled();
  });
});

describe('extraction actions with a session', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.AUTH_MODE = 'none';
    h.requireViewer.mockResolvedValue(admin);
  });

  it('re-extract one course: maps arguments, records the actor and user, revalidates', async () => {
    h.requireViewer.mockResolvedValue(user);
    h.getOwnedProjectBySlug.mockResolvedValue(course);
    h.enqueueProjectExtractions.mockResolvedValue(counts);
    const { reextractCourseAction } = await import('./extraction');
    expect(await reextractCourseAction('algo', true)).toEqual(counts);
    expect(h.getOwnedProjectBySlug).toHaveBeenCalledWith(user, 'algo');
    const [, ids, opts] = h.enqueueProjectExtractions.mock.calls[0] ?? [];
    expect(ids).toEqual(['p1']);
    expect(opts).toMatchObject({ force: true, maxPdfBytes: 123, userId: 'u1' });
    expect(typeof opts.requestedBy).toBe('string');
    expect(h.revalidatePath).toHaveBeenCalledWith('/c/algo/settings/extraction');
  });

  it('refuses a research project or an unknown slug', async () => {
    const { reextractCourseAction, cancelQueuedExtractionsAction } = await import('./extraction');
    h.getOwnedProjectBySlug.mockResolvedValue({ ...course, kind: 'research' });
    expect(await reextractCourseAction('algo')).toEqual({ error: 'Course not found.' });
    h.getOwnedProjectBySlug.mockResolvedValue(undefined);
    expect(await cancelQueuedExtractionsAction('nope')).toEqual({ error: 'Course not found.' });
    expect(h.enqueueProjectExtractions).not.toHaveBeenCalled();
    expect(h.cancelQueuedExtractions).not.toHaveBeenCalled();
  });

  it('re-extract all: every course, archived included', async () => {
    h.listProjects.mockResolvedValue([course, { ...course, id: 'p2', slug: 'ml' }]);
    h.enqueueProjectExtractions.mockResolvedValue(counts);
    const { reextractAllCoursesAction } = await import('./extraction');
    await reextractAllCoursesAction();
    expect(h.listProjects).toHaveBeenCalledWith({ kind: 'course', status: 'all' });
    expect(h.enqueueProjectExtractions.mock.calls[0]?.[1]).toEqual(['p1', 'p2']);
    expect(h.enqueueProjectExtractions.mock.calls[0]?.[2]).toMatchObject({ force: false });
  });

  it("re-extract all queues each owner's courses as that owner's jobs", async () => {
    h.listProjects.mockResolvedValue([
      { ...course, ownerUserId: 'u1' },
      { ...course, id: 'p2', ownerUserId: 'u2' },
      { ...course, id: 'p3', ownerUserId: 'u1' },
    ]);
    h.enqueueProjectExtractions.mockResolvedValue(counts);
    const { reextractAllCoursesAction } = await import('./extraction');
    expect(await reextractAllCoursesAction()).toEqual({
      queued: 2,
      alreadyQueued: 0,
      upToDate: 4,
      ineligible: 6,
    });
    expect(h.enqueueProjectExtractions.mock.calls.map(([, ids, opts]) => [ids, opts.userId])).toEqual([
      [['p1', 'p3'], 'u1'],
      [['p2'], 'u2'],
    ]);
  });

  it('refuses the all-courses and cancel-everything forms to a viewer who is not an admin', async () => {
    h.requireViewer.mockResolvedValue(user);
    const { reextractAllCoursesAction, cancelQueuedExtractionsAction } = await import('./extraction');
    const refused = { error: 'Only an admin can do this.' };
    expect(await reextractAllCoursesAction(true)).toEqual(refused);
    expect(await cancelQueuedExtractionsAction()).toEqual(refused);
    expect(h.listProjects).not.toHaveBeenCalled();
    expect(h.enqueueProjectExtractions).not.toHaveBeenCalled();
    expect(h.cancelQueuedExtractions).not.toHaveBeenCalled();
  });

  it('cancel: scoped to a course, or everything without a slug', async () => {
    h.getOwnedProjectBySlug.mockResolvedValue(course);
    h.cancelQueuedExtractions.mockResolvedValue(4);
    const { cancelQueuedExtractionsAction } = await import('./extraction');
    expect(await cancelQueuedExtractionsAction('algo')).toEqual({ cancelled: 4 });
    expect(h.cancelQueuedExtractions).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ projectId: 'p1' }),
    );
    expect(await cancelQueuedExtractionsAction()).toEqual({ cancelled: 4 });
    expect(h.cancelQueuedExtractions).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.not.objectContaining({ projectId: expect.anything() }),
    );
  });

  it('rejects malformed input without touching the core', async () => {
    const { reextractCourseAction } = await import('./extraction');
    expect(await reextractCourseAction('')).toEqual({ error: 'Invalid request.' });
    expect(h.enqueueProjectExtractions).not.toHaveBeenCalled();
  });
});
