// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  setExtractionPagesMode: vi.fn(),
  enqueuePagesSync: vi.fn(),
  estimatePagesSwitch: vi.fn(),
  listProjects: vi.fn(),
  revalidatePath: vi.fn(),
}));

process.env.AUTH_MODE = 'github';
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/cache', () => ({ revalidatePath: h.revalidatePath }));
vi.mock('@/db/client', () => ({ db: { marker: 'db' } }));
vi.mock('@/core/extraction/settings', async (orig) => ({
  ...(await orig<typeof import('@/core/extraction/settings')>()),
  setExtractionPagesMode: h.setExtractionPagesMode,
}));
vi.mock('@/core/extraction/pages-enqueue', () => ({ enqueuePagesSync: h.enqueuePagesSync }));
vi.mock('@/core/extraction/pages-estimate', () => ({ estimatePagesSwitch: h.estimatePagesSwitch }));
vi.mock('@/lib/pages-sync-job', () => ({ pagesEmbeddingsCurrent: vi.fn(), pagesPricing: vi.fn() }));
vi.mock('@/lib/projects', () => ({ listProjects: h.listProjects }));

const counts = { queued: 2, alreadyQueued: 0, upToDate: 1 };

describe('extraction pages actions without a session', () => {
  beforeEach(() => vi.clearAllMocks());
  it('reject with UnauthorizedError before validating, reading or writing', async () => {
    const a = await import('./extraction-pages');
    const { UnauthorizedError } = await import('@/lib/require-session');
    await expect(a.estimatePagesFlipAction('v2')).rejects.toBeInstanceOf(UnauthorizedError);
    await expect(a.setExtractionPagesModeAction('nonsense')).rejects.toBeInstanceOf(UnauthorizedError);
    for (const fn of [h.setExtractionPagesMode, h.enqueuePagesSync, h.estimatePagesSwitch, h.listProjects])
      expect(fn).not.toHaveBeenCalled();
  });
});

describe('extraction pages actions with a session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.AUTH_MODE = 'none';
    h.listProjects.mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]);
    h.enqueuePagesSync.mockResolvedValue(counts);
  });

  it('estimates over every course, archived ones included, and writes nothing', async () => {
    h.estimatePagesSwitch.mockResolvedValue({ mode: 'v2', docs: 3 });
    const { estimatePagesFlipAction } = await import('./extraction-pages');
    expect(await estimatePagesFlipAction('v2')).toEqual({ mode: 'v2', docs: 3 });
    expect(h.listProjects).toHaveBeenCalledWith({ kind: 'course', status: 'all' });
    expect(h.estimatePagesSwitch.mock.calls[0]?.slice(1, 3)).toEqual([['p1', 'p2'], 'v2']);
    expect(h.setExtractionPagesMode).not.toHaveBeenCalled();
    expect(h.enqueuePagesSync).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'v2'])('saves %s with the actor, then queues every course', async (mode) => {
    const { setExtractionPagesModeAction } = await import('./extraction-pages');
    expect(await setExtractionPagesModeAction(mode)).toEqual({ mode, counts });
    const [, m, opts] = h.setExtractionPagesMode.mock.calls[0] ?? [];
    expect(m).toBe(mode);
    expect(opts.by.length).toBeGreaterThan(0);
    const [, ids, queued] = h.enqueuePagesSync.mock.calls[0] ?? [];
    expect(ids).toEqual(['p1', 'p2']);
    expect(queued).toEqual({ mode, requestedBy: opts.by });
    expect(h.setExtractionPagesMode.mock.invocationCallOrder[0]).toBeLessThan(
      h.enqueuePagesSync.mock.invocationCallOrder[0] as number,
    );
    expect(h.revalidatePath).toHaveBeenCalledWith('/settings');
  });

  it.each([undefined, 'V2', '', 2])('rejects the value %j', async (bad) => {
    const a = await import('./extraction-pages');
    expect(await a.setExtractionPagesModeAction(bad)).toEqual({ error: 'Unknown mode.' });
    expect(await a.estimatePagesFlipAction(bad)).toEqual({ error: 'Unknown mode.' });
    expect(h.setExtractionPagesMode).not.toHaveBeenCalled();
    expect(h.estimatePagesSwitch).not.toHaveBeenCalled();
  });

  it('returns errors, not throws', async () => {
    const a = await import('./extraction-pages');
    h.estimatePagesSwitch.mockRejectedValue(new Error('db down'));
    expect(await a.estimatePagesFlipAction('v2')).toEqual({ error: 'Could not estimate the cost.' });
    h.setExtractionPagesMode.mockRejectedValueOnce(new Error('db down'));
    expect(await a.setExtractionPagesModeAction('v2')).toEqual({ error: 'Could not save the setting.' });
    expect(h.enqueuePagesSync).not.toHaveBeenCalled();
    h.enqueuePagesSync.mockRejectedValueOnce(new Error('db down'));
    expect(await a.setExtractionPagesModeAction('v2')).toEqual({
      error: 'The setting was saved, but the documents could not all be queued. Switch again to retry.',
    });
  });
});
