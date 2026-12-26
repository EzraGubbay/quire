'use server';

import { INDEX_KEY_RE } from '@quire/shared';
import { revalidatePath } from 'next/cache';
import type { Viewer } from '@/core/identity/viewer';
import { acceptCourseIndex, editCourseIndex } from '@/core/indexes/store';
import { db } from '@/db/client';
import {
  applyIndexEdit,
  type EditRefusal,
  type EntryValues,
  type IndexEdit,
  indexEditSchema,
} from '@/lib/index-edit';
import { currentFeature } from '@/lib/platform-server';
import { getOwnedProjectBySlug, projectBase, projectMeta } from '@/lib/projects';
import { requireSession } from '@/lib/require-session';
import { requireViewer } from '@/lib/require-viewer';

export type IndexActionResult =
  | { ok: true; revision: number; hiddenAfter?: boolean }
  | {
      ok: false;
      error: string;
      conflict?: 'stale' | 'entry-changed' | 'entry-gone';
      current?: EntryValues | null;
      fieldErrors?: Record<string, string>;
    };

const fail = (
  error: string,
  more: Partial<Extract<IndexActionResult, { ok: false }>> = {},
): IndexActionResult => ({
  ok: false,
  error,
  ...more,
});

const MSG = {
  off: 'Editing indexes is turned off.',
  input: 'That change could not be read.',
  course: 'Course not found.',
  notFound: 'This index no longer exists. Reload the page.',
  staleEdit:
    'A new draft of this index arrived from chat while you were editing. Reload to see it; your changes stay in this form.',
  staleAccept: 'This draft changed since you opened it. Reload and review it before accepting.',
  gone: 'This entry is no longer in the index. Reload the page.',
  changed: 'This entry was changed somewhere else since you opened it.',
  inUse: 'Entries from later lectures still use this, so it cannot be deleted yet. Edit it instead.',
  empty: 'An index needs at least one entry.',
  failed: 'Could not save. Try again.',
};

const validRevision = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1;

/** The viewer's course, or null; only a course has indexes, and another user's course reads as missing. */
async function courseFor(viewer: Viewer, slug: unknown) {
  if (typeof slug !== 'string') return null;
  const project = await getOwnedProjectBySlug(viewer, slug);
  return project && project.kind === 'course' ? project : null;
}

/** Store issues to field errors: the entry's own path prefix is stripped (`cards[3].title` becomes `title`). */
function issueErrors(
  issues: Array<{ path: string; message: string }>,
  entryPath: string | null,
): IndexActionResult {
  const fieldErrors: Record<string, string> = {};
  let other: string | undefined;
  for (const i of issues) {
    const own =
      entryPath === null
        ? i.path === 'title'
          ? 'title'
          : undefined
        : i.path.startsWith(`${entryPath}.`)
          ? i.path.slice(entryPath.length + 1)
          : undefined;
    if (own !== undefined) fieldErrors[own] ??= i.message;
    else other ??= i.path.match(/^[a-z]+$/) && /too small|>=\s*1/i.test(i.message) ? MSG.empty : i.message;
  }
  if (Object.keys(fieldErrors).length > 0) return fail('Check the highlighted fields.', { fieldErrors });
  if (other === MSG.empty) return fail(MSG.empty);
  return fail(`This change would make the index invalid: ${other ?? 'unknown problem'}`);
}

function refusal(r: EditRefusal): IndexActionResult {
  switch (r.reason) {
    case 'stale':
      return fail(MSG.staleEdit, { conflict: 'stale' });
    case 'entry-gone':
      return fail(MSG.gone, { conflict: 'entry-gone' });
    case 'entry-changed':
      return fail(MSG.changed, { conflict: 'entry-changed', current: r.current });
    case 'in-use':
      return fail(MSG.inUse);
    case 'unknown-field':
      return fail(MSG.input);
  }
}

/**
 * Corrects one entry of a course index (or its title, or deletes the entry). The client sends a patch, never the
 * index: it is merged into the full, ungated data under the row lock, so entries the learned-through marker hides
 * stay as they are. Saving also accepts a draft.
 */
export async function editIndexEntryAction(
  slug: string,
  key: string,
  revision: number,
  edit: IndexEdit,
): Promise<IndexActionResult> {
  const viewer = await requireViewer();
  // The row records who wrote it by login.
  const login = await requireSession();
  const parsed = indexEditSchema.safeParse(edit);
  if (typeof key !== 'string' || !INDEX_KEY_RE.test(key) || !validRevision(revision) || !parsed.success)
    return fail(MSG.input);
  if ((await currentFeature('indexes.edit')).level === 'off') return fail(MSG.off);
  const project = await courseFor(viewer, slug);
  if (!project) return fail(MSG.course);
  const marker = projectMeta(project).learnedThrough.lecture;

  let entryPath: string | null = null;
  let hiddenAfter = false;
  try {
    const r = await editCourseIndex(
      db,
      project.id,
      key,
      (cur) => {
        const applied = applyIndexEdit(cur, parsed.data, revision, marker);
        if (!applied.ok) return { ok: false, refusal: applied.refusal };
        entryPath = applied.entryPath;
        hiddenAfter = applied.hiddenAfter;
        return { ok: true, title: applied.title, data: applied.data };
      },
      { login },
    );
    switch (r.status) {
      case 'saved':
        revalidatePath(`${projectBase(project)}/indexes`, 'layout');
        return { ok: true, revision: r.index.revision, ...(hiddenAfter ? { hiddenAfter: true } : {}) };
      case 'unchanged':
        return { ok: true, revision: r.index.revision };
      case 'invalid':
        return issueErrors(r.issues, entryPath);
      case 'refused':
        return refusal(r.refusal);
      case 'conflict':
        return fail(MSG.notFound);
    }
  } catch (err) {
    // Never log the patch or the index: they hold the student's content.
    console.error('[indexes edit]', err instanceof Error ? err.name : 'unknown');
    return fail(MSG.failed);
  }
}

/** Accepts the draft the student reviewed, without changing its data. A newer draft is refused as stale. */
export async function acceptIndexDraftAction(
  slug: string,
  key: string,
  revision: number,
): Promise<IndexActionResult> {
  const viewer = await requireViewer();
  const login = await requireSession();
  if (typeof key !== 'string' || !INDEX_KEY_RE.test(key) || !validRevision(revision)) return fail(MSG.input);
  if ((await currentFeature('indexes.edit')).level === 'off') return fail(MSG.off);
  const project = await courseFor(viewer, slug);
  if (!project) return fail(MSG.course);
  try {
    const r = await acceptCourseIndex(db, project.id, key, revision, { login });
    switch (r.status) {
      case 'accepted':
        revalidatePath(`${projectBase(project)}/indexes`, 'layout');
        return { ok: true, revision: r.index.revision };
      case 'unchanged':
        return { ok: true, revision: r.index.revision };
      case 'conflict':
        return fail(r.reason === 'stale' ? MSG.staleAccept : MSG.notFound, {
          ...(r.reason === 'stale' ? { conflict: 'stale' as const } : {}),
        });
    }
  } catch (err) {
    console.error('[indexes accept]', err instanceof Error ? err.name : 'unknown');
    return fail(MSG.failed);
  }
}
