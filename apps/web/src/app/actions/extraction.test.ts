// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  enqueueProjectExtractions: vi.fn(),
  cancelQueuedExtractions: vi.fn(),
  getProjectBySlug: vi.fn(),
  listProjects: vi.fn(),
  revalidatePath: vi.fn(),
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
  getProjectBySlug: h.getProjectBySlug,
  listProjects: h.listProjects,
  projectBase: (p: { slug: string }) => `/c/${p.slug}`,
}));

const course = { id: 'p1', slug: 'algo', kind: 'course' };
const counts = { queued: 1, alreadyQueued: 0, upToDate: 2, ineligible: 3 };

describe('extraction actions without a session', () => {
  beforeEach(() => vi.clearAllMocks());
  it('reject with UnauthorizedError and touch nothing', async () => {
    const a = await import('./extraction');
    const { UnauthorizedError } = await import('@/lib/require-session');
    await expect(a.reextractCourseAction('algo')).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(a.reextractAllCoursesAction()).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(a.cancelQueuedExtractionsAction()).rejects.toBeInstanceOf(UnauthorizedError);
    expect(h.getProjectBySlug).not.toHaveBeenCalled();
    expect(h.listProjects).not.toHaveBeenCalled();
    expect(h.enqueueProjectExtractions).not.toHaveBeenCalled();
    expect(h.cancelQueuedExtractions).not.toHaveBeenCalled();
  });
});

describe('extraction actions with a session', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    process.env.AUTH_MODE = 'none';
  });

  it('re-extract one course: maps arguments, records the actor, revalidates', async () => {
    h.getProjectBySlug.mockResolvedValue(course);
    h.enqueueProjectExtractions.mockResolvedValue(counts);
    const { reextractCourseAction } = await import('./extraction');
    expect(await reextractCourseAction('algo', true)).toEqual(counts);
    const [, ids, opts] = h.enqueueProjectExtractions.mock.calls[0] ?? [];
    expect(ids).toEqual(['p1']);
    expect(opts).toMatchObject({ force: true, maxPdfBytes: 123 });
    expect(typeof opts.requestedBy).toBe('string');
    expect(h.revalidatePath).toHaveBeenCalledWith('/c/algo/settings/extraction');
  });

  it('refuses a research project or an unknown slug', async () => {
    const { reextractCourseAction, cancelQueuedExtractionsAction } = await import('./extraction');
    h.getProjectBySlug.mockResolvedValue({ ...course, kind: 'research' });
    expect(await reextractCourseAction('algo')).toEqual({ error: 'Course not found.' });
    h.getProjectBySlug.mockResolvedValue(undefined);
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

  it('cancel: scoped to a course, or everything without a slug', async () => {
    h.getProjectBySlug.mockResolvedValue(course);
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
