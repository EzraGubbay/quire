// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  requireSession: vi.fn(),
  requireViewer: vi.fn(),
  viewer: { userId: '00000000-0000-4000-8000-00000000000a', role: 'user' as const, via: 'session' as const },
  editCourseIndex: vi.fn(),
  acceptCourseIndex: vi.fn(),
  getProjectBySlug: vi.fn(),
  revalidatePath: vi.fn(),
  currentFeature: vi.fn(),
  marker: { lecture: 2 as number | null },
}));

vi.mock('@/lib/require-session', () => ({ requireSession: h.requireSession }));
vi.mock('@/lib/require-viewer', () => ({ requireViewer: h.requireViewer }));
vi.mock('@/core/indexes/store', () => ({
  editCourseIndex: h.editCourseIndex,
  acceptCourseIndex: h.acceptCourseIndex,
}));
vi.mock('@/db/client', () => ({ db: { marker: 'db' } }));
vi.mock('@/lib/projects', () => ({
  // The viewer-bound lookup; `getProjectBySlug` stands for its answer, so the tests below read as before.
  getOwnedProjectBySlug: (viewer: unknown, slug: string) => {
    expect(viewer).toBe(h.viewer);
    return h.getProjectBySlug(slug);
  },
  projectBase: (p: { slug: string }) => `/c/${p.slug}`,
  projectMeta: () => ({ learnedThrough: h.marker }),
}));
vi.mock('next/cache', () => ({ revalidatePath: h.revalidatePath }));
vi.mock('@/lib/platform-server', () => ({ currentFeature: h.currentFeature }));

import type { IndexEdit } from '@/lib/index-edit';
import { acceptIndexDraftAction, editIndexEntryAction } from './indexes';

const row = {
  id: 'row-id',
  projectId: 'p1',
  key: 'alpha',
  kind: 'cards' as const,
  title: 'Alpha',
  draft: false,
  revision: 2,
  actorLogin: null,
  data: {
    cards: [
      { unit: 1, title: 'Visible', cue: 'q', body: 'a' },
      { unit: 3, title: 'Hidden', cue: 'q', body: 'a' },
    ],
  },
};
const titleEdit: IndexEdit = { op: 'title', base: 'Alpha', title: 'Beta' };
const cardEdit = (over: Record<string, unknown> = {}): IndexEdit => ({
  op: 'update',
  key: 'c:1:0',
  base: { unit: 1, title: 'Visible', cue: 'q', body: 'a', fields: [], where: null },
  values: { title: 'Changed' },
  ...over,
});

/** The store runs the real patch callback against `row`, then reports `status`. */
function storeRuns(status: 'saved' | 'unchanged' = 'saved') {
  h.editCourseIndex.mockImplementation(async (_db, _p, _k, change) => {
    const c = change(row);
    if (!c.ok) return { status: 'refused', refusal: c.refusal };
    return { status, index: { ...row, revision: row.revision + 1 } };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.marker.lecture = 2;
  h.requireViewer.mockResolvedValue(h.viewer);
  h.requireSession.mockResolvedValue('ada');
  h.getProjectBySlug.mockResolvedValue({ id: 'p1', slug: 'algo', kind: 'course' });
  h.currentFeature.mockResolvedValue({ platform: 'desktop', level: 'on' });
  storeRuns();
  h.acceptCourseIndex.mockResolvedValue({ status: 'accepted', index: { ...row, revision: 3 } });
});

const noStoreCall = () => {
  expect(h.editCourseIndex).not.toHaveBeenCalled();
  expect(h.acceptCourseIndex).not.toHaveBeenCalled();
};

describe('index actions: gatekeeping', () => {
  it('throws before anything else when there is no viewer', async () => {
    h.requireViewer.mockRejectedValue(new Error('unauthenticated'));
    await expect(editIndexEntryAction('algo', 'alpha', 2, titleEdit)).rejects.toThrow('unauthenticated');
    await expect(acceptIndexDraftAction('algo', 'alpha', 2)).rejects.toThrow('unauthenticated');
    expect(h.requireSession).not.toHaveBeenCalled();
    expect(h.getProjectBySlug).not.toHaveBeenCalled();
    noStoreCall();
  });

  it('throws before anything else when unauthenticated', async () => {
    h.requireSession.mockRejectedValue(new Error('unauthenticated'));
    await expect(editIndexEntryAction('algo', 'alpha', 2, titleEdit)).rejects.toThrow('unauthenticated');
    await expect(acceptIndexDraftAction('algo', 'alpha', 2)).rejects.toThrow('unauthenticated');
    expect(h.getProjectBySlug).not.toHaveBeenCalled();
    expect(h.currentFeature).not.toHaveBeenCalled();
    noStoreCall();
  });

  it('passes the session login as the actor and the course id and key to the store', async () => {
    await editIndexEntryAction('algo', 'alpha', 2, titleEdit);
    expect(h.editCourseIndex).toHaveBeenCalledWith({ marker: 'db' }, 'p1', 'alpha', expect.any(Function), {
      login: 'ada',
    });
    await acceptIndexDraftAction('algo', 'alpha', 2);
    expect(h.acceptCourseIndex).toHaveBeenCalledWith({ marker: 'db' }, 'p1', 'alpha', 2, { login: 'ada' });
  });

  it('refuses when the flag is off, without a store call', async () => {
    h.currentFeature.mockResolvedValue({ platform: 'phone', level: 'off' });
    expect(h.currentFeature).not.toHaveBeenCalled();
    const a = await editIndexEntryAction('algo', 'alpha', 2, titleEdit);
    const b = await acceptIndexDraftAction('algo', 'alpha', 2);
    expect(h.currentFeature).toHaveBeenCalledWith('indexes.edit');
    for (const r of [a, b]) expect(r).toEqual({ ok: false, error: 'Editing indexes is turned off.' });
    noStoreCall();
  });

  it('refuses a research project, a missing project and a non-string slug without a store call', async () => {
    h.getProjectBySlug.mockResolvedValue({ id: 'p2', slug: 'lab', kind: 'research' });
    expect(await editIndexEntryAction('lab', 'alpha', 2, titleEdit)).toEqual({
      ok: false,
      error: 'Course not found.',
    });
    h.getProjectBySlug.mockResolvedValue(undefined);
    expect(await acceptIndexDraftAction('nope', 'alpha', 2)).toEqual({
      ok: false,
      error: 'Course not found.',
    });
    expect(await acceptIndexDraftAction({} as unknown as string, 'alpha', 2)).toEqual({
      ok: false,
      error: 'Course not found.',
    });
    noStoreCall();
  });

  it('refuses bad keys, revisions and patches without a store call', async () => {
    const bad = { ok: false, error: 'That change could not be read.' };
    for (const key of ['', 'Alpha', '../x', 'a'.repeat(65), '-a'])
      expect(await editIndexEntryAction('algo', key, 2, titleEdit)).toEqual(bad);
    for (const rev of [0, -1, 1.5, Number.NaN, '2' as unknown as number])
      expect(await editIndexEntryAction('algo', 'alpha', rev, titleEdit)).toEqual(bad);
    for (const e of [null, {}, { op: 'title' }, { op: 'update', key: 'c:1:0', base: null }, { op: 'drop' }])
      expect(await editIndexEntryAction('algo', 'alpha', 2, e as unknown as IndexEdit)).toEqual(bad);
    expect(await acceptIndexDraftAction('algo', 'Alpha', 2)).toEqual(bad);
    expect(await acceptIndexDraftAction('algo', 'alpha', 0)).toEqual(bad);
    noStoreCall();
  });

  it('reports an unknown field name as unreadable input, and writes nothing', async () => {
    const r = await editIndexEntryAction('algo', 'alpha', 2, cardEdit({ values: { x: 1 } }));
    expect(r).toEqual({ ok: false, error: 'That change could not be read.' });
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });
});

describe('index actions: results', () => {
  it('saved: ok with the new revision, and revalidates /indexes with layout', async () => {
    const r = await editIndexEntryAction('algo', 'alpha', 2, cardEdit());
    expect(r).toEqual({ ok: true, revision: 3 });
    expect(h.revalidatePath).toHaveBeenCalledTimes(1);
    expect(h.revalidatePath).toHaveBeenCalledWith('/c/algo/indexes', 'layout');
  });

  it('saved with a unit past the marker reports hiddenAfter', async () => {
    const r = await editIndexEntryAction('algo', 'alpha', 2, cardEdit({ values: { unit: 5 } }));
    expect(r).toEqual({ ok: true, revision: 3, hiddenAfter: true });
  });

  it('unchanged: ok without revalidating', async () => {
    storeRuns('unchanged');
    const r = await editIndexEntryAction('algo', 'alpha', 2, cardEdit());
    expect(r).toEqual({ ok: true, revision: 3 });
    expect(h.revalidatePath).not.toHaveBeenCalled();
    h.acceptCourseIndex.mockResolvedValue({ status: 'unchanged', index: { ...row, revision: 4 } });
    expect(await acceptIndexDraftAction('algo', 'alpha', 2)).toEqual({ ok: true, revision: 4 });
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });

  it('accepted: ok and revalidates once', async () => {
    expect(await acceptIndexDraftAction('algo', 'alpha', 2)).toEqual({ ok: true, revision: 3 });
    expect(h.revalidatePath).toHaveBeenCalledTimes(1);
    expect(h.revalidatePath).toHaveBeenCalledWith('/c/algo/indexes', 'layout');
  });

  it('not-found', async () => {
    h.editCourseIndex.mockResolvedValue({ status: 'conflict', reason: 'not-found' });
    h.acceptCourseIndex.mockResolvedValue({ status: 'conflict', reason: 'not-found' });
    const e = { ok: false, error: 'This index no longer exists. Reload the page.' };
    expect(await editIndexEntryAction('algo', 'alpha', 2, titleEdit)).toEqual(e);
    expect(await acceptIndexDraftAction('algo', 'alpha', 2)).toEqual(e);
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });

  it('stale edit on a draft, and stale accept', async () => {
    h.editCourseIndex.mockImplementation(async (_d, _p, _k, change) => {
      const c = change({ ...row, draft: true, revision: 9 });
      return c.ok ? { status: 'saved', index: row } : { status: 'refused', refusal: c.refusal };
    });
    expect(await editIndexEntryAction('algo', 'alpha', 2, titleEdit)).toEqual({
      ok: false,
      error:
        'A new draft of this index arrived from chat while you were editing. Reload to see it; your changes stay in this form.',
      conflict: 'stale',
    });
    h.acceptCourseIndex.mockResolvedValue({ status: 'conflict', reason: 'stale' });
    expect(await acceptIndexDraftAction('algo', 'alpha', 2)).toEqual({
      ok: false,
      error: 'This draft changed since you opened it. Reload and review it before accepting.',
      conflict: 'stale',
    });
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });

  it('entry-gone: the same answer for a hidden key and a forged key', async () => {
    const hidden = await editIndexEntryAction('algo', 'alpha', 2, cardEdit({ key: 'c:3:0' }));
    const forged = await editIndexEntryAction('algo', 'alpha', 2, cardEdit({ key: 'c:7:7' }));
    const gone = {
      ok: false,
      error: 'This entry is no longer in the index. Reload the page.',
      conflict: 'entry-gone',
    };
    expect(hidden).toEqual(gone);
    expect(forged).toEqual(gone);
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });

  it('entry-changed carries the current values', async () => {
    const r = await editIndexEntryAction('algo', 'alpha', 2, cardEdit({ base: { title: 'Old' } }));
    expect(r).toEqual({
      ok: false,
      error: 'This entry was changed somewhere else since you opened it.',
      conflict: 'entry-changed',
      current: { unit: 1, title: 'Visible', cue: 'q', body: 'a', fields: [], where: null },
    });
  });

  it('in-use: a delete blocked by hidden references', async () => {
    h.editCourseIndex.mockResolvedValue({ status: 'refused', refusal: { reason: 'in-use', hidden: 2 } });
    const r = await editIndexEntryAction('algo', 'alpha', 2, {
      op: 'delete',
      key: 'c:1:0',
      base: { title: 'Visible' },
    });
    expect(r).toEqual({
      ok: false,
      error: 'Entries from later lectures still use this, so it cannot be deleted yet. Edit it instead.',
    });
  });

  it('invalid: field errors have the entry path stripped', async () => {
    h.editCourseIndex.mockImplementation(async (_d, _p, _k, change) => {
      change(row);
      return {
        status: 'invalid',
        issues: [
          { path: 'cards[0].title', message: 'Too big' },
          { path: 'cards[0].fields[1].name', message: 'Bad name' },
        ],
        more: 0,
      };
    });
    const r = await editIndexEntryAction('algo', 'alpha', 2, cardEdit());
    expect(r).toEqual({
      ok: false,
      error: 'Check the highlighted fields.',
      fieldErrors: { title: 'Too big', 'fields[1].name': 'Bad name' },
    });
    expect(h.revalidatePath).not.toHaveBeenCalled();
  });

  it('invalid: an index-wide problem, and the minimum-of-one list failure', async () => {
    h.editCourseIndex.mockImplementation(async (_d, _p, _k, change) => {
      change(row);
      return { status: 'invalid', issues: [{ path: 'cards', message: 'two cells for row "a"' }], more: 0 };
    });
    expect(await editIndexEntryAction('algo', 'alpha', 2, cardEdit())).toEqual({
      ok: false,
      error: 'This change would make the index invalid: two cells for row "a"',
    });
    h.editCourseIndex.mockImplementation(async (_d, _p, _k, change) => {
      change(row);
      return {
        status: 'invalid',
        issues: [{ path: 'cards', message: 'Too small: expected array to have >=1 items' }],
        more: 0,
      };
    });
    expect(await editIndexEntryAction('algo', 'alpha', 2, cardEdit())).toEqual({
      ok: false,
      error: 'An index needs at least one entry.',
    });
  });

  it('invalid: a title problem maps to the title field', async () => {
    h.editCourseIndex.mockImplementation(async (_d, _p, _k, change) => {
      change(row);
      return { status: 'invalid', issues: [{ path: 'title', message: 'Too small' }], more: 0 };
    });
    expect(await editIndexEntryAction('algo', 'alpha', 2, { ...titleEdit, title: '' })).toMatchObject({
      ok: false,
      fieldErrors: { title: 'Too small' },
    });
  });

  it('logs an unexpected error by name only, never with content', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.editCourseIndex.mockRejectedValue(new TypeError('secret-student-content'));
    h.acceptCourseIndex.mockRejectedValue(new RangeError('secret-student-content'));
    const a = await editIndexEntryAction(
      'algo',
      'alpha',
      2,
      cardEdit({ values: { body: 'secret-student-content' } }),
    );
    const b = await acceptIndexDraftAction('algo', 'alpha', 2);
    expect(a).toEqual({ ok: false, error: 'Could not save. Try again.' });
    expect(b).toEqual({ ok: false, error: 'Could not save. Try again.' });
    expect(spy.mock.calls).toEqual([
      ['[indexes edit]', 'TypeError'],
      ['[indexes accept]', 'RangeError'],
    ]);
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secret-student-content');
    expect(h.revalidatePath).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('with no marker every key is visible (the gate is off)', async () => {
    h.marker.lecture = null;
    const r = await editIndexEntryAction(
      'algo',
      'alpha',
      2,
      cardEdit({
        key: 'c:3:0',
        base: { unit: 3, title: 'Hidden', cue: 'q', body: 'a', fields: [], where: null },
      }),
    );
    expect(r).toEqual({ ok: true, revision: 3 });
  });
});
