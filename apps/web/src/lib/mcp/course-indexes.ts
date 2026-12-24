// Data functions behind put_course_index and get_course_index: resolve the course (course server scope only),
// call the core index store, and shape the answer for a model. Errors are thrown as IndexToolError with
// actionable text; the SDK turns them into isError results. Course indexes are written as drafts by a key
// caller, so the stored actor is null (see core/indexes/store.ts).
import { gateIndex, type IndexKind } from '@quire/shared';
import { revalidatePath } from 'next/cache';
import { getCourseIndex, listCourseIndexes, putCourseIndex } from '@/core/indexes/store';
import { db } from '@/db/client';
import { projectBase, projectMeta } from '@/lib/projects';
import { UserFacingError } from '@/lib/user-error';
import { indexLimits } from './course-index-tools';
import { resolveCourse } from './courses';

/** A failure whose message is written for the model. Anything else is an internal error: log it, show a generic text. */
export class IndexToolError extends UserFacingError {}

const kb = (n: number) => `${Math.round(n / 1024)} KB`;

async function courseOr(ref: string) {
  const p = await resolveCourse(ref);
  if (!p) throw new IndexToolError(`No course found for "${ref}". Call list_courses for the valid slugs.`);
  return p;
}

const beyond = (lecture: number | null, hidden: number) =>
  lecture !== null && hidden > 0 ? { lecture, entries: hidden } : null;

const readCall = (slug: string, key: string) => `get_course_index {course:"${slug}", key:"${key}"}`;

export interface PutArgs {
  course: string;
  key: string;
  kind: IndexKind;
  title: string;
  data: Record<string, unknown>;
  revision?: number;
}

export async function putCourseIndexTool(args: PutArgs) {
  const { maxBytes } = indexLimits();
  const size = new TextEncoder().encode(JSON.stringify(args.data)).length;
  if (size > maxBytes)
    throw new IndexToolError(
      `data is ${kb(size)}, over the ${kb(maxBytes)} limit for one call (an MCP transport limit). ` +
        'Split it into several indexes, for example one per part of the course.',
    );
  const p = await courseOr(args.course);
  const r = await putCourseIndex(
    db,
    p.id,
    {
      key: args.key,
      kind: args.kind,
      title: args.title,
      data: args.data,
      revision: args.revision,
      draft: true,
    },
    { login: null },
  );
  if (r.status === 'invalid') {
    const total = r.issues.length + r.more;
    const lines = r.issues.map((i) => `- ${i.path}: ${i.message}`);
    if (r.more > 0) lines.push(`…and ${r.more} more.`);
    throw new IndexToolError(
      `Invalid data for a ${args.kind} index (${total} ${total === 1 ? 'problem' : 'problems'}):\n${lines.join('\n')}`,
    );
  }
  if (r.status === 'conflict') {
    const k = args.key;
    if (r.reason === 'not-found')
      throw new IndexToolError(
        `No index "${k}" in course "${p.slug}" to replace; omit revision to create it.`,
      );
    if (r.reason === 'stale')
      throw new IndexToolError(
        `Index "${k}" changed since you read it. Call ${readCall(p.slug, k)} again, keep the student's changes, and pass the new revision.`,
      );
    if (r.reason === 'corrected')
      throw new IndexToolError(
        `Index "${k}" has the student's corrections, so it is not replaced blindly. Call ${readCall(p.slug, k)}, keep their changes, and pass its revision.`,
      );
    throw new IndexToolError(
      `Index "${k}" was created by another call at the same moment; call put_course_index again.`,
    );
  }
  if (r.status !== 'unchanged') {
    try {
      revalidatePath(`${projectBase(p)}/indexes`);
    } catch {
      // Outside a request scope: the page revalidates on next visit.
    }
  }
  const lecture = projectMeta(p).learnedThrough.lecture;
  return {
    course: { slug: p.slug, name: p.name },
    key: r.index.key,
    kind: r.index.kind,
    title: r.index.title,
    status: r.status,
    revision: r.index.revision,
    draft: r.index.draft,
    beyondMarker: beyond(lecture, gateIndex(r.index, lecture).hidden),
    next: `Saved as a draft. Read it back with ${readCall(p.slug, r.index.key)}.`,
  };
}

export async function getCourseIndexTool(args: { course: string; key?: string }) {
  const p = await courseOr(args.course);
  const course = { slug: p.slug, name: p.name };
  if (args.key === undefined) {
    const rows = await listCourseIndexes(db, p.id);
    return {
      course,
      indexes: rows.map((i) => ({
        key: i.key,
        kind: i.kind,
        title: i.title,
        draft: i.draft,
        revision: i.revision,
        updatedAt: i.updatedAt.toISOString(),
      })),
      next: 'Pass key to read one.',
    };
  }
  const idx = await getCourseIndex(db, p.id, args.key);
  if (!idx) {
    const keys = (await listCourseIndexes(db, p.id)).map((i) => `"${i.key}"`);
    throw new IndexToolError(
      `No index "${args.key}" in course "${p.slug}". ` +
        (keys.length > 0
          ? `Its indexes: ${keys.join(', ')}.`
          : 'It has no indexes yet; create one with put_course_index.'),
    );
  }
  const lecture = projectMeta(p).learnedThrough.lecture;
  return {
    course,
    key: idx.key,
    kind: idx.kind,
    title: idx.title,
    draft: idx.draft,
    revision: idx.revision,
    updatedAt: idx.updatedAt.toISOString(),
    beyondMarker: beyond(lecture, gateIndex(idx, lecture).hidden),
    data: idx.data,
  };
}
