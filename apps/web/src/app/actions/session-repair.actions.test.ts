// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  order: [] as string[],
  requireViewer: vi.fn(),
  requireSession: vi.fn(),
  getOwnedProjectBySlug: vi.fn(),
  loadRepairState: vi.fn(),
  applyRepair: vi.fn(),
  undoRepair: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/require-viewer', () => ({ requireViewer: h.requireViewer }));
vi.mock('@/lib/require-session', () => ({ requireSession: h.requireSession }));
vi.mock('@/lib/projects', () => ({
  getOwnedProjectBySlug: h.getOwnedProjectBySlug,
  projectBase: () => '/c/algo',
}));
vi.mock('@/lib/session-repair', () => ({ loadRepairState: h.loadRepairState }));
vi.mock('@/db/client', () => ({ db: { marker: 'db' } }));
vi.mock('next/cache', () => ({ revalidatePath: h.revalidatePath }));
vi.mock('@/core/sessions/repair-apply', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/core/sessions/repair-apply')>()),
  applyRepair: h.applyRepair,
  undoRepair: h.undoRepair,
}));

const { RepairConflictError } = await import('@/core/sessions/repair-apply');
const { applySessionRepairAction, previewSessionRepairAction, undoSessionRepairAction } = await import(
  './session-repair'
);

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const emptyState = () => ({
  sessions: [
    {
      id: SESSION_ID,
      kind: 'lecture',
      number: 6,
      title: '',
      displayTitle: 'Lecture 6',
      createdAt: new Date(0),
      hasNoteText: false,
    },
  ],
  documents: [],
  notes: [],
});
const ANOMALY = `empty_session:${SESSION_ID}`;
const VIEWER = { userId: 'u1', role: 'user', via: 'session' };

beforeEach(() => {
  vi.clearAllMocks();
  h.order.length = 0;
  h.requireViewer.mockImplementation(async () => {
    h.order.push('requireViewer');
    return VIEWER;
  });
  h.requireSession.mockImplementation(async () => {
    h.order.push('requireSession');
    return 'tester';
  });
  h.getOwnedProjectBySlug.mockImplementation(async () => {
    h.order.push('getOwnedProjectBySlug');
    return { id: 'p1', slug: 'algo', kind: 'course' };
  });
  h.loadRepairState.mockImplementation(async () => emptyState());
  h.applyRepair.mockResolvedValue({ repairId: 'r1', ops: [] });
  h.undoRepair.mockResolvedValue({ inverse: [] });
});

describe('session repair actions', () => {
  it("calls requireViewer before anything else and resolves the course among the viewer's own", async () => {
    await previewSessionRepairAction('algo', ANOMALY);
    await applySessionRepairAction('algo', ANOMALY, undefined, 'a'.repeat(64));
    await undoSessionRepairAction('algo', SESSION_ID);
    expect(h.order[0]).toBe('requireViewer');
    expect(h.order.filter((x) => x === 'requireViewer')).toHaveLength(3);
    expect(h.order.filter((x) => x === 'requireSession')).toHaveLength(3);
    expect(h.order.indexOf('requireSession')).toBeLessThan(h.order.indexOf('getOwnedProjectBySlug'));
    expect(h.getOwnedProjectBySlug).toHaveBeenCalledWith(VIEWER, 'algo');
  });

  it('undo records who undid it', async () => {
    expect(await undoSessionRepairAction('algo', SESSION_ID)).toEqual({ ok: true });
    expect(h.undoRepair).toHaveBeenCalledWith({ marker: 'db' }, 'p1', SESSION_ID, 'tester');
  });

  it("another user's course answers like a missing one", async () => {
    h.getOwnedProjectBySlug.mockResolvedValue(undefined);
    for (const r of [
      await previewSessionRepairAction('theirs', ANOMALY),
      await applySessionRepairAction('theirs', ANOMALY, undefined, 'a'.repeat(64)),
      await undoSessionRepairAction('theirs', SESSION_ID),
    ])
      expect(r).toEqual({ error: 'Course not found' });
    expect(h.loadRepairState).not.toHaveBeenCalled();
    expect(h.undoRepair).not.toHaveBeenCalled();
  });

  it('previews a plan with ops and a digest as plain JSON', async () => {
    const r = await previewSessionRepairAction('algo', ANOMALY);
    expect(r.ok).toBe(true);
    expect(r.plan?.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(r.plan?.ops.map((o) => o.op)).toEqual(['deleteSession']);
    expect(r.sessions).toEqual([{ id: SESSION_ID, kind: 'lecture', label: 'Lecture 6' }]);
    expect(structuredClone(r)).toEqual(r);
  });

  it('refuses apply when the digest no longer matches, without writing', async () => {
    const r = await applySessionRepairAction('algo', ANOMALY, undefined, 'f'.repeat(64));
    expect(r).toMatchObject({ code: 'stale_preview' });
    expect(h.applyRepair).not.toHaveBeenCalled();
  });

  it('applies with a matching digest, as the session login, and revalidates', async () => {
    const preview = await previewSessionRepairAction('algo', ANOMALY);
    const digest = preview.plan?.digest ?? '';
    h.applyRepair.mockResolvedValue({
      repairId: 'r1',
      ops: [
        {
          op: 'deleteSession',
          session: { id: SESSION_ID, kind: 'lecture', label: 'Lecture 6' },
          number: 6,
          title: '',
        },
      ],
    });
    const r = await applySessionRepairAction('algo', ANOMALY, preview.plan?.choice, digest);
    expect(r).toEqual({ ok: true });
    expect(h.applyRepair).toHaveBeenCalledWith(
      { marker: 'db' },
      'p1',
      expect.objectContaining({ anomalyId: ANOMALY, actor: 'tester' }),
    );
    const paths = h.revalidatePath.mock.calls.map((c) => c[0]);
    expect(paths).toEqual(
      expect.arrayContaining([
        '/settings',
        '/c/algo/settings',
        '/c/algo/lectures',
        '/c/algo/documents',
        `/c/algo/lectures/${SESSION_ID}`,
      ]),
    );
  });

  it('refuses research projects', async () => {
    h.getOwnedProjectBySlug.mockResolvedValue({ id: 'p2', slug: 'r', kind: 'research' });
    for (const r of [
      await previewSessionRepairAction('r', ANOMALY),
      await applySessionRepairAction('r', ANOMALY, undefined, 'a'.repeat(64)),
      await undoSessionRepairAction('r', SESSION_ID),
    ])
      expect(r.error).toBe('Session repair is for courses only.');
    expect(h.loadRepairState).not.toHaveBeenCalled();
  });

  it('rejects invalid input before touching the database', async () => {
    expect(await previewSessionRepairAction('algo', 'nope:1')).toEqual({ error: 'Invalid input' });
    expect(await previewSessionRepairAction('algo', ANOMALY, { kind: 'bogus' })).toEqual({
      error: 'Invalid input',
    });
    expect(await applySessionRepairAction('algo', ANOMALY, undefined, 'short')).toEqual({
      error: 'Invalid input',
    });
    expect(await undoSessionRepairAction('algo', 'not-a-uuid')).toEqual({ error: 'Invalid input' });
    expect(h.loadRepairState).not.toHaveBeenCalled();
    expect(h.applyRepair).not.toHaveBeenCalled();
    expect(h.undoRepair).not.toHaveBeenCalled();
  });

  it('returns conflicts as an error and a code', async () => {
    const preview = await previewSessionRepairAction('algo', ANOMALY);
    h.applyRepair.mockRejectedValue(new RepairConflictError('conflict', 'Lecture 6 is no longer empty.', 1));
    expect(await applySessionRepairAction('algo', ANOMALY, undefined, preview.plan?.digest ?? '')).toEqual({
      error: 'Lecture 6 is no longer empty.',
      code: 'conflict',
    });
    h.undoRepair.mockRejectedValue(new RepairConflictError('newer_repair', 'Undo the newer repair first.'));
    expect(await undoSessionRepairAction('algo', SESSION_ID)).toEqual({
      error: 'Undo the newer repair first.',
      code: 'newer_repair',
    });
  });

  it('maps an unexpected error to plain JSON instead of throwing', async () => {
    const preview = await previewSessionRepairAction('algo', ANOMALY);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.applyRepair.mockRejectedValue(new Error('boom'));
    expect(await applySessionRepairAction('algo', ANOMALY, undefined, preview.plan?.digest ?? '')).toEqual({
      error: 'Something went wrong. Nothing was changed.',
      code: 'internal',
    });
    h.undoRepair.mockRejectedValue(new TypeError('zod'));
    expect(await undoSessionRepairAction('algo', SESSION_ID)).toMatchObject({ code: 'internal' });
    log.mockRestore();
  });
});
