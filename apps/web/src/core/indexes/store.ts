// Course index store (`course_indexes`): structured, exam-shaped data (tree, relations, graph, cards, matrix) per
// course. Next-free so that two transports (MCP now, web actions later) share one set of rules.
//
// Consumer contract:
// - Every write validates the data with the kind's schema in @quire/shared and stores `revision` + 1 on a replace.
// - An AI write (`draft: true`) may replace an index without a revision only while it is still a draft. Once the
//   student has accepted or edited it, a replace must pass the stored `revision`, so their corrections are never
//   lost to a blind overwrite. In-app edits and accepts must therefore write `draft = false` and bump `revision`:
//   `editCourseIndex` and `acceptCourseIndex` below do, and `putCourseIndex` stays the AI/MCP whole-replace path.
// - The learned-through gate is applied when indexes are read for display, never when they are stored: a whole
//   course may be stored ahead of the marker.
// - `actorLogin` is who last wrote the row (null for key callers and the system). It is per-row, not ownership:
//   indexes are shared by everyone with access to the course.
import { isDeepStrictEqual } from 'node:util';
import {
  type IndexIssue,
  type IndexKind,
  indexKeySchema,
  indexTitleSchema,
  parseIndexData,
  type TypedIndex,
} from '@quire/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { type CourseIndexRow, courseIndexes } from '@/db/schema';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** The database handle, or a transaction of it, so a caller can read inside its own transaction. */
export type IndexDb = Db | Tx;

export type CourseIndex = Omit<CourseIndexRow, 'kind' | 'data'> & TypedIndex;
export type CourseIndexSummary = Pick<
  CourseIndexRow,
  'key' | 'kind' | 'title' | 'draft' | 'revision' | 'updatedAt'
>;

/** The course's indexes by key, without their data. */
export function listCourseIndexes(db: IndexDb, projectId: string): Promise<CourseIndexSummary[]> {
  return db
    .select({
      key: courseIndexes.key,
      kind: courseIndexes.kind,
      title: courseIndexes.title,
      draft: courseIndexes.draft,
      revision: courseIndexes.revision,
      updatedAt: courseIndexes.updatedAt,
    })
    .from(courseIndexes)
    .where(eq(courseIndexes.projectId, projectId))
    .orderBy(asc(courseIndexes.key));
}

// Stored data was validated on write, so the kind/data pair is trusted on read.
const typed = (row: CourseIndexRow): CourseIndex => row as CourseIndex;

export async function getCourseIndex(
  db: IndexDb,
  projectId: string,
  key: string,
): Promise<CourseIndex | undefined> {
  const [row] = await db
    .select()
    .from(courseIndexes)
    .where(and(eq(courseIndexes.projectId, projectId), eq(courseIndexes.key, key)));
  return row && typed(row);
}

export interface PutIndexInput {
  key: string;
  kind: IndexKind;
  title: string;
  data: unknown;
  /** The stored revision the caller read. Required to replace an index that is no longer a draft. */
  revision?: number;
  draft: boolean;
}

export type PutIndexResult =
  | { status: 'created' | 'replaced' | 'unchanged'; index: CourseIndex }
  | { status: 'invalid'; issues: IndexIssue[]; more: number }
  | { status: 'conflict'; reason: 'not-found' | 'stale' | 'corrected' | 'raced' };

/**
 * Creates the index, or replaces it whole (no merge), under a revision guard:
 * - no row: created (`not-found` if the caller passed a revision, `raced` if another create won);
 * - identical kind, title and data: `unchanged`, nothing written, so a retry after a lost response is a no-op;
 * - a revision that is not the stored one: `stale`;
 * - no revision and the stored index is not a draft: `corrected`;
 * - otherwise replaced, with `revision` + 1. The kind may change.
 */
export async function putCourseIndex(
  db: Db,
  projectId: string,
  input: PutIndexInput,
  actor: { login: string | null },
): Promise<PutIndexResult> {
  const key = indexKeySchema.safeParse(input.key);
  const title = indexTitleSchema.safeParse(input.title);
  if (!key.success || !title.success) {
    const issues: IndexIssue[] = [];
    if (!key.success) issues.push({ path: 'key', message: key.error.issues[0]?.message ?? 'invalid key' });
    if (!title.success)
      issues.push({ path: 'title', message: title.error.issues[0]?.message ?? 'invalid title' });
    return { status: 'invalid', issues, more: 0 };
  }
  const parsed = parseIndexData(input.kind, input.data);
  if (!parsed.ok) return { status: 'invalid', issues: parsed.issues, more: parsed.more };

  const values = {
    kind: input.kind,
    title: title.data,
    data: parsed.data,
    draft: input.draft,
    actorLogin: actor.login,
  };

  return db.transaction(async (tx): Promise<PutIndexResult> => {
    const [row] = await tx
      .select()
      .from(courseIndexes)
      .where(and(eq(courseIndexes.projectId, projectId), eq(courseIndexes.key, key.data)))
      .for('update');

    if (!row) {
      if (input.revision !== undefined) return { status: 'conflict', reason: 'not-found' };
      const [created] = await tx
        .insert(courseIndexes)
        .values({ projectId, key: key.data, ...values })
        .onConflictDoNothing({ target: [courseIndexes.projectId, courseIndexes.key] })
        .returning();
      return created ? { status: 'created', index: typed(created) } : { status: 'conflict', reason: 'raced' };
    }

    // The JSON round-trip drops undefined keys, so this compares like the stored jsonb copy.
    if (
      row.kind === values.kind &&
      row.title === values.title &&
      isDeepStrictEqual(row.data, JSON.parse(JSON.stringify(parsed.data)))
    )
      return { status: 'unchanged', index: typed(row) };

    if (input.revision !== undefined && input.revision !== row.revision)
      return { status: 'conflict', reason: 'stale' };
    if (input.revision === undefined && !row.draft) return { status: 'conflict', reason: 'corrected' };

    const [replaced] = await tx
      .update(courseIndexes)
      .set({ ...values, revision: sql`${courseIndexes.revision} + 1`, updatedAt: sql`now()` })
      .where(eq(courseIndexes.id, row.id))
      .returning();
    if (!replaced) throw new Error('course index vanished under its row lock');
    return { status: 'replaced', index: typed(replaced) };
  });
}

/** What an edit callback decides: the new title and data, or a refusal the caller defined. */
export type EditChange<R> = { ok: true; title: string; data: unknown } | { ok: false; refusal: R };

export type EditIndexResult<R> =
  | { status: 'saved' | 'unchanged'; index: CourseIndex }
  | { status: 'invalid'; issues: IndexIssue[]; more: number }
  | { status: 'refused'; refusal: R }
  | { status: 'conflict'; reason: 'not-found' };

/**
 * Read-modify-write under the row lock, for in-app corrections. `change` sees the locked full row (ungated data)
 * and returns the whole new title and data, so entries it does not touch are carried over as they are. The result
 * is validated with the kind's schema. A save always writes `draft = false`, `revision + 1` and the actor, because
 * an edit also accepts the index. Identical title and data on an index that is already accepted is `unchanged`
 * (nothing written); on a draft it is saved, which accepts it. The kind never changes. `change` must not throw
 * for expected outcomes: return a refusal instead.
 */
export async function editCourseIndex<R>(
  db: Db,
  projectId: string,
  key: string,
  change: (current: CourseIndex) => EditChange<R>,
  actor: { login: string | null },
): Promise<EditIndexResult<R>> {
  return db.transaction(async (tx): Promise<EditIndexResult<R>> => {
    const [row] = await tx
      .select()
      .from(courseIndexes)
      .where(and(eq(courseIndexes.projectId, projectId), eq(courseIndexes.key, key)))
      .for('update');
    if (!row) return { status: 'conflict', reason: 'not-found' };

    const changed = change(typed(row));
    if (!changed.ok) return { status: 'refused', refusal: changed.refusal };

    const title = indexTitleSchema.safeParse(changed.title);
    if (!title.success)
      return {
        status: 'invalid',
        issues: [{ path: 'title', message: title.error.issues[0]?.message ?? 'invalid title' }],
        more: 0,
      };
    const parsed = parseIndexData(row.kind, changed.data);
    if (!parsed.ok) return { status: 'invalid', issues: parsed.issues, more: parsed.more };

    if (
      !row.draft &&
      row.title === title.data &&
      isDeepStrictEqual(row.data, JSON.parse(JSON.stringify(parsed.data)))
    )
      return { status: 'unchanged', index: typed(row) };

    const [saved] = await tx
      .update(courseIndexes)
      .set({
        title: title.data,
        data: parsed.data,
        draft: false,
        actorLogin: actor.login,
        revision: sql`${courseIndexes.revision} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(courseIndexes.id, row.id))
      .returning();
    if (!saved) throw new Error('course index vanished under its row lock');
    return { status: 'saved', index: typed(saved) };
  });
}

export type AcceptIndexResult =
  | { status: 'accepted' | 'unchanged'; index: CourseIndex }
  | { status: 'conflict'; reason: 'not-found' | 'stale' };

/**
 * Accepts the draft the student reviewed. The revision must be the stored one (a newer AI draft is `stale`, so
 * content the student has not seen is never accepted); the data is not touched. An index that is already accepted
 * is `unchanged`, so a retry after a lost response is a no-op. An accept writes `draft = false`, `revision + 1`
 * and the actor.
 */
export async function acceptCourseIndex(
  db: Db,
  projectId: string,
  key: string,
  revision: number,
  actor: { login: string | null },
): Promise<AcceptIndexResult> {
  return db.transaction(async (tx): Promise<AcceptIndexResult> => {
    const [row] = await tx
      .select()
      .from(courseIndexes)
      .where(and(eq(courseIndexes.projectId, projectId), eq(courseIndexes.key, key)))
      .for('update');
    if (!row) return { status: 'conflict', reason: 'not-found' };
    if (!row.draft) return { status: 'unchanged', index: typed(row) };
    if (row.revision !== revision) return { status: 'conflict', reason: 'stale' };
    const [accepted] = await tx
      .update(courseIndexes)
      .set({
        draft: false,
        actorLogin: actor.login,
        revision: sql`${courseIndexes.revision} + 1`,
        updatedAt: sql`now()`,
      })
      .where(eq(courseIndexes.id, row.id))
      .returning();
    if (!accepted) throw new Error('course index vanished under its row lock');
    return { status: 'accepted', index: typed(accepted) };
  });
}
