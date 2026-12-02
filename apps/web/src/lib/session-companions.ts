// A session's recording companion (`session_companions`): reads and locked writes. Callers must already have
// resolved the session inside its project; this module takes a session id and trusts it.
//
// Consumer contract:
// - A write validates first and only then opens its transaction, so a refused write creates no row.
// - Each field in a patch replaces the stored field, an omitted field is kept, and `null` (or an empty list) clears.
//   `marks` are never touched by `putCompanion`.
// - Every write takes the row lock, so a put of the chapters and a concurrent answer or mark save cannot lose each
//   other's write.
// - `actorLogin` is who last wrote the row (null for key callers and the system); the data belongs to the course.
import {
  type Chapter,
  type CompanionMark,
  chaptersSchema,
  companionMarksSchema,
  type MarkOp,
  type PreQuestion,
  preQuestionsSchema,
  recordingUrlSchema,
} from '@quire/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { ZodType } from 'zod';
import { applyMarkOp, MarkLimitError } from '@/core/companion/marks';
import { carryAnswers, sortChapters } from '@/core/companion/merge';
import { db } from '@/db/client';
import { documents, type SessionCompanion, sessionCompanions } from '@/db/schema';

/** A refusal whose text is meant for the caller (the owner, or the assistant that sent the input). */
export class CompanionInputError extends Error {}

export interface CompanionPatch {
  recordingUrl?: string | null;
  preQuestions?: { q: string; prediction: boolean }[] | null;
  /** Wire-shaped; sorted by start and validated here. */
  chapters?: Chapter[] | null;
}

type Field = 'recordingUrl' | 'preQuestions' | 'chapters';

export interface PutResult {
  row: SessionCompanion;
  changed: Field[];
  answersDropped: number;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function getCompanion(sessionId: string): Promise<SessionCompanion | undefined> {
  const [row] = await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, sessionId));
  return row;
}

/**
 * Takes the row lock for a session's companion inside `tx`. With `create`, the row is inserted first when missing
 * (a write that must create it); without, a missing row comes back `undefined` and nothing is created.
 */
async function lockRow(
  tx: Tx,
  sessionId: string,
  { create }: { create: boolean },
): Promise<SessionCompanion | undefined> {
  if (create) await tx.insert(sessionCompanions).values({ sessionId }).onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(sessionCompanions)
    .where(eq(sessionCompanions.sessionId, sessionId))
    .for('update');
  return row;
}

function path(p: PropertyKey[]): string {
  return p.map((k, i) => (typeof k === 'number' ? `[${k}]` : i === 0 ? String(k) : `.${String(k)}`)).join('');
}

/** Parses `value`, or throws every issue's message; messages starting with "chapter at" already name their place. */
function parseField<T>(name: Field, schema: ZodType<T>, value: unknown): T {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  const msgs = r.error.issues.map((i) =>
    i.message.startsWith('chapter at ') ? i.message : `${path([name, ...i.path])}: ${i.message}`,
  );
  throw new CompanionInputError(msgs.join('; '));
}

/** Validates (throwing `CompanionInputError`), then writes in one locked transaction. Never touches marks. */
export async function putCompanion(
  sessionId: string,
  patch: CompanionPatch,
  actor: string | null,
): Promise<PutResult> {
  const changed: Field[] = [];
  const set: Partial<Pick<SessionCompanion, 'recordingUrl' | 'chapters'>> = {};
  let nextQuestions: { q: string; prediction: boolean }[] | undefined;

  if (patch.recordingUrl !== undefined) {
    changed.push('recordingUrl');
    set.recordingUrl =
      patch.recordingUrl === null ? null : parseField('recordingUrl', recordingUrlSchema, patch.recordingUrl);
  }
  if (patch.preQuestions !== undefined) {
    changed.push('preQuestions');
    nextQuestions =
      patch.preQuestions === null
        ? []
        : parseField('preQuestions', preQuestionsSchema, patch.preQuestions).map(({ q, prediction }) => ({
            q,
            prediction,
          }));
  }
  if (patch.chapters !== undefined) {
    changed.push('chapters');
    set.chapters =
      patch.chapters === null ? [] : parseField('chapters', chaptersSchema, sortChapters(patch.chapters));
  }
  if (changed.length === 0) {
    throw new CompanionInputError('pass at least one of recordingUrl, preQuestions or chapters');
  }

  return db.transaction(async (tx) => {
    const current = await lockRow(tx, sessionId, { create: true });
    if (!current) throw new Error('session companion row missing after insert');
    let answersDropped = 0;
    const values: Partial<SessionCompanion> = { ...set, actorLogin: actor, updatedAt: new Date() };
    if (nextQuestions) {
      const carried = carryAnswers(current.preQuestions as PreQuestion[], nextQuestions);
      values.preQuestions = carried.list;
      answersDropped = carried.dropped;
    }
    const [row] = await tx
      .update(sessionCompanions)
      .set(values)
      .where(eq(sessionCompanions.sessionId, sessionId))
      .returning();
    if (!row) throw new Error('session companion update returned no row');
    return { row, changed, answersDropped };
  });
}

/**
 * Saves the student's answer to one pre-question, under the row lock. `q` is the question text the student saw: when
 * the questions changed since (the text at `index` differs, or the index is gone), nothing is written and this
 * returns false. An empty answer clears it. Never creates the row and never touches the other fields.
 */
export async function setPreQuestionAnswer(
  sessionId: string,
  index: number,
  q: string,
  answer: string,
  actor: string | null,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const row = await lockRow(tx, sessionId, { create: false });
    if (!row) return false;
    const list = row.preQuestions as PreQuestion[];
    const current = list[index];
    if (!current || current.q !== q.trim()) return false;
    const { answer: _old, ...rest } = current;
    const next = list.map((p, i) => (i === index ? (answer.trim() ? { ...rest, answer } : rest) : p));
    await tx
      .update(sessionCompanions)
      .set({ preQuestions: next, actorLogin: actor, updatedAt: new Date() })
      .where(eq(sessionCompanions.sessionId, sessionId));
    return true;
  });
}

const MARK_LIMIT_MESSAGE = 'This session already has 200 marks. Delete some in Clear questions to add more.';

/**
 * Applies one change to the session's "?" marks under the row lock and returns the stored list. Only an add creates
 * the row; any other change on a session without one creates nothing and returns []. Never touches the other fields.
 * Throws `CompanionInputError` past the mark limit, and the transaction rolls back (a first add leaves no row).
 */
export async function changeMarks(
  sessionId: string,
  op: MarkOp,
  actor: string | null,
): Promise<CompanionMark[]> {
  return db.transaction(async (tx) => {
    const row = await lockRow(tx, sessionId, { create: op.op === 'add' });
    if (!row) return [];
    let next: CompanionMark[];
    try {
      next = applyMarkOp(row.marks as CompanionMark[], op);
    } catch (e) {
      if (e instanceof MarkLimitError) throw new CompanionInputError(MARK_LIMIT_MESSAGE);
      throw e;
    }
    const checked = companionMarksSchema.safeParse(next);
    if (!checked.success)
      throw new CompanionInputError(`marks: ${checked.error.issues[0]?.message ?? 'invalid'}`);
    await tx
      .update(sessionCompanions)
      .set({ marks: checked.data, actorLogin: actor, updatedAt: new Date() })
      .where(eq(sessionCompanions.sessionId, sessionId));
    return checked.data;
  });
}

/** id → title for the given ids that are documents of this project. */
export async function documentTitles(projectId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(and(eq(documents.projectId, projectId), inArray(documents.id, ids)));
  return new Map(rows.map((r) => [r.id, r.title]));
}

/** What the session page shows of a companion; plain data, safe to pass to a client component. */
export interface CompanionView {
  recordingUrl: string | null;
  chapters: Chapter[];
  preQuestions: PreQuestion[];
  marks: CompanionMark[];
  /** fileId → title, only for documents of this course that still exist. */
  refTitles: Record<string, string>;
}

/** The session's companion for display, or null when there is no row or nothing worth showing yet. */
export async function companionView(projectId: string, sessionId: string): Promise<CompanionView | null> {
  const row = await getCompanion(sessionId);
  if (!row) return null;
  const chapters = row.chapters as Chapter[];
  const ids = [...new Set(chapters.flatMap((c) => (c.refs ?? []).map((r) => r.fileId)))];
  const titles = await documentTitles(projectId, ids);
  return {
    recordingUrl: row.recordingUrl,
    chapters,
    preQuestions: row.preQuestions as PreQuestion[],
    marks: row.marks as CompanionMark[],
    refTitles: Object.fromEntries(titles),
  };
}
