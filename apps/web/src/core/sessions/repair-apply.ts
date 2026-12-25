/**
 * Applies and undoes session repairs against the database.
 *
 * One transaction per call, under a per-project advisory lock, so repairs and undos of one course never
 * interleave. Every operation is a compare-and-set on the value the plan was built from, scoped to the
 * project: if any row no longer matches, nothing is written and the whole transaction rolls back
 * (the history row included). Where session numbers are unique in the database, an operation that would take a
 * number in use is one of those conflicts, so undoing the repair of a duplicate is refused.
 *
 * Takes the database handle as an argument and imports nothing from Next, so it stays in core.
 */
import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { sessionRepairs } from '@/db/schema';
import { NEW_SESSION, type RepairChoice, type RepairOp, repairOpSchema, type SessionPtr } from './repair-ops';
import { isSessionNumberConflict } from './unique';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type RepairDb = Db | Tx;

export type RepairConflictCode = 'conflict' | 'newer_repair' | 'already_undone' | 'not_found';

export class RepairConflictError extends Error {
  constructor(
    readonly code: RepairConflictCode,
    message: string,
    /** Index of the operation that failed, when one did. */
    readonly opIndex?: number,
  ) {
    super(message);
    this.name = 'RepairConflictError';
  }
}

export interface ApplyPlan {
  anomalyId: string;
  choice: RepairChoice;
  ops: RepairOp[];
  /** Login of whoever asked for the repair; null for the system. */
  actor?: string | null;
}

interface Ctx {
  projectId: string;
  /** `clock_timestamp()` read right after the project lock was taken, as text so microseconds survive. */
  at: string;
  /** Set while undoing: sessions the repair touched must not have been edited since it was applied. */
  undoOf?: string;
}

const uuidOrNull = (id: string | null | undefined) => sql`${id ?? null}::uuid`;
/**
 * Takes the per-project lock and then reads the clock, so timestamps follow lock order: a repair that waited for
 * the lock is stamped after the one it waited for. (`now()` is the transaction start, taken before the wait.)
 */
async function lockProject(tx: Tx, projectId: string): Promise<string> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`session_repairs:${projectId}`}, 0))`);
  const rows = await tx.execute<{ at: string }>(sql`SELECT clock_timestamp()::text AS at`);
  const at = rows[0]?.at;
  if (!at) throw new Error('clock_timestamp returned no row');
  return at;
}
const stamp = (ctx: Ctx) => sql`${ctx.at}::timestamptz`;

/** The session `updated_at` guard used while undoing; the second branch allows a session this undo already wrote. */
const untouched = (ctx: Ctx) =>
  ctx.undoOf
    ? sql` AND (updated_at = (SELECT applied_at FROM session_repairs WHERE id = ${ctx.undoOf}::uuid) OR updated_at = ${stamp(ctx)})`
    : sql``;

/** The `updated_at` a session has right now (as text), so the inverse can put it back. Null when the row is gone. */
async function priorUpdatedAt(tx: Tx, projectId: string, sessionId: string): Promise<string | undefined> {
  const rows = await tx.execute<{ u: string }>(sql`
    SELECT updated_at::text AS u FROM sessions
    WHERE id = ${sessionId}::uuid AND project_id = ${projectId}::uuid FOR UPDATE`);
  return rows[0]?.u;
}

/** The Postgres error behind a driver error (drizzle wraps it as `cause`). */
function pgError(err: unknown): { code?: string; constraint_name?: string } | undefined {
  for (let e: unknown = err, i = 0; e && typeof e === 'object' && i < 4; i++) {
    if ('code' in e && typeof (e as { code: unknown }).code === 'string') return e as { code: string };
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}
const pgCode = (err: unknown) => pgError(err)?.code;
const isPkViolation = (err: unknown): boolean => {
  const e = pgError(err);
  return e?.code === '23505' && e.constraint_name === 'sessions_pkey';
};

const ptrText = (p: SessionPtr | null): string => (p ? p.label : 'no session');

/** Runs one operation as a compare-and-set and returns its inverse. Throws `conflict` on a miss. */
async function exec(tx: Tx, ctx: Ctx, op: RepairOp, index: number): Promise<RepairOp> {
  const p = ctx.projectId;
  const miss = (message: string): never => {
    throw new RepairConflictError('conflict', message, index);
  };
  /** For a write that sets a session number: a clash with another session is a conflict, anything else is not. */
  const missIfTaken =
    (message: string) =>
    (err: unknown): never => {
      if (isSessionNumberConflict(err)) return miss(message);
      throw err;
    };
  switch (op.op) {
    case 'moveDoc': {
      const rows = await tx.execute(sql`
        UPDATE documents SET session_id = ${uuidOrNull(op.to?.id)}, updated_at = ${stamp(ctx)}
        WHERE id = ${op.docId}::uuid AND project_id = ${p}::uuid
          AND session_id IS NOT DISTINCT FROM ${uuidOrNull(op.from?.id)}
          AND (${uuidOrNull(op.to?.id)} IS NULL
               OR EXISTS (SELECT 1 FROM sessions WHERE id = ${uuidOrNull(op.to?.id)} AND project_id = ${p}::uuid))
        RETURNING id`);
      if (rows.length === 0) miss(`'${op.docName}' is no longer in ${ptrText(op.from)}.`);
      return { ...op, from: op.to, to: op.from };
    }
    case 'moveNote': {
      const rows = await tx.execute(sql`
        UPDATE notes SET session_id = ${uuidOrNull(op.to?.id)}, updated_at = ${stamp(ctx)}
        WHERE id = ${op.noteId}::uuid AND project_id = ${p}::uuid
          AND session_id IS NOT DISTINCT FROM ${uuidOrNull(op.from?.id)}${op.requireEmpty ? sql` AND body !~ '[^[:space:]]'` : sql``}
          AND (${uuidOrNull(op.to?.id)} IS NULL
               OR EXISTS (SELECT 1 FROM sessions WHERE id = ${uuidOrNull(op.to?.id)} AND project_id = ${p}::uuid))
        RETURNING id`);
      if (rows.length === 0) miss(`The note '${op.noteTitle}' is no longer in ${ptrText(op.from)}.`);
      const { requireEmpty: _r, ...rest } = op;
      return { ...rest, from: op.to, to: op.from };
    }
    case 'retitleDoc': {
      const rows = await tx.execute(sql`
        UPDATE documents SET title = ${op.to}, updated_at = ${stamp(ctx)}
        WHERE id = ${op.docId}::uuid AND project_id = ${p}::uuid AND title = ${op.from}
        RETURNING id`);
      if (rows.length === 0)
        miss(`'${op.docName}' was renamed after the repair; its title is no longer '${op.from}'.`);
      return { ...op, from: op.to, to: op.from };
    }
    case 'createSession': {
      const exists = `${op.session.label} already exists now.`;
      // The catch covers a session created between the NOT EXISTS check and the insert.
      const rows = await tx
        .execute<{ id: string }>(sql`
        INSERT INTO sessions (project_id, kind, number, title, date, created_at, updated_at)
        SELECT ${p}::uuid, ${op.session.kind}::session_kind, ${op.number}, ${op.title}, NULL, ${stamp(ctx)}, ${stamp(ctx)}
        WHERE NOT EXISTS (
          SELECT 1 FROM sessions WHERE project_id = ${p}::uuid AND kind = ${op.session.kind}::session_kind AND number = ${op.number})
        RETURNING id`)
        .catch(missIfTaken(exists));
      const id = rows[0]?.id;
      if (!id) return miss(exists);
      return {
        op: 'deleteSession',
        session: { ...op.session, id },
        number: op.number,
        title: op.title,
      };
    }
    case 'renumberSession': {
      const noDup = op.restore
        ? sql``
        : sql` AND NOT EXISTS (SELECT 1 FROM sessions s2 WHERE s2.project_id = ${p}::uuid
                 AND s2.kind = ${op.session.kind}::session_kind AND s2.number = ${op.to} AND s2.id <> ${op.session.id}::uuid)`;
      const before = await priorUpdatedAt(tx, p, op.session.id);
      const refused = `${op.session.label} changed after the repair, or number ${op.to} is taken.`;
      const rows = await tx
        .execute(sql`
        UPDATE sessions SET number = ${op.to}, updated_at = ${op.restoreUpdatedAt ? sql`${op.restoreUpdatedAt}::timestamptz` : stamp(ctx)}
        WHERE id = ${op.session.id}::uuid AND project_id = ${p}::uuid
          AND kind = ${op.session.kind}::session_kind AND number = ${op.from}${noDup}${untouched(ctx)}
        RETURNING id`)
        .catch(missIfTaken(refused));
      if (rows.length === 0) miss(refused);
      return { ...op, from: op.to, to: op.from, restore: true, restoreUpdatedAt: before };
    }
    case 'retitleSession': {
      const before = await priorUpdatedAt(tx, p, op.session.id);
      const rows = await tx.execute(sql`
        UPDATE sessions SET title = ${op.to}, updated_at = ${op.restoreUpdatedAt ? sql`${op.restoreUpdatedAt}::timestamptz` : stamp(ctx)}
        WHERE id = ${op.session.id}::uuid AND project_id = ${p}::uuid AND title = ${op.from}${untouched(ctx)}
        RETURNING id`);
      if (rows.length === 0) miss(`${op.session.label} was edited after the repair.`);
      return { ...op, from: op.to, to: op.from, restoreUpdatedAt: before };
    }
    case 'deleteSession': {
      const rows = await tx.execute<{
        id: string;
        kind: SessionPtr['kind'];
        number: number;
        title: string;
        date: string | null;
        created_at: string;
        updated_at: string;
      }>(sql`
        DELETE FROM sessions
        WHERE id = ${op.session.id}::uuid AND project_id = ${p}::uuid AND kind = ${op.session.kind}::session_kind
          AND number = ${op.number} AND title = ${op.title}
          AND NOT EXISTS (SELECT 1 FROM documents WHERE session_id = ${op.session.id}::uuid)
          AND NOT EXISTS (SELECT 1 FROM notes WHERE session_id = ${op.session.id}::uuid)
          AND NOT EXISTS (SELECT 1 FROM session_companions WHERE session_id = ${op.session.id}::uuid)${untouched(ctx)}
        RETURNING id, kind, number, title, date::text AS date, created_at::text AS created_at, updated_at::text AS updated_at`);
      const row = rows[0];
      if (!row) return miss(`${op.session.label} is no longer empty, or was edited.`);
      return {
        op: 'restoreSession',
        snapshot: {
          id: row.id,
          kind: row.kind,
          number: row.number,
          title: row.title,
          date: row.date,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
      };
    }
    case 'restoreSession': {
      const s = op.snapshot;
      const label = `${s.kind === 'lecture' ? 'Lecture' : 'Recitation'} ${s.number}`;
      try {
        // A savepoint, so a duplicate key does not abort the surrounding transaction before we report it.
        await tx.transaction(async (inner) => {
          await inner.execute(sql`
            INSERT INTO sessions (id, project_id, kind, number, title, date, created_at, updated_at)
            VALUES (${s.id}::uuid, ${p}::uuid, ${s.kind}::session_kind, ${s.number}, ${s.title},
                    ${s.date}::date, ${s.createdAt}::timestamptz, ${s.updatedAt}::timestamptz)`);
        });
      } catch (err) {
        if (isPkViolation(err))
          return miss(`Cannot restore ${label}: a session with that id already exists.`);
        if (isSessionNumberConflict(err))
          return miss(`Cannot restore ${label}: another ${label} exists now.`);
        return miss(`Cannot restore ${label}: database error ${pgCode(err) ?? 'unknown'}.`);
      }
      return {
        op: 'deleteSession',
        session: { id: s.id, kind: s.kind, label },
        number: s.number,
        title: s.title,
      };
    }
  }
}

/** Replaces the plan's placeholder id with the id of the session the plan created. */
function resolve(op: RepairOp, id: string): RepairOp {
  const fix = (p: SessionPtr | null): SessionPtr | null => (p && p.id === NEW_SESSION ? { ...p, id } : p);
  if (op.op === 'moveDoc' || op.op === 'moveNote') return { ...op, from: fix(op.from), to: fix(op.to) };
  if (op.op === 'createSession') return { ...op, session: fix(op.session) as SessionPtr };
  if (op.op === 'renumberSession' || op.op === 'retitleSession' || op.op === 'deleteSession')
    return { ...op, session: fix(op.session) as SessionPtr };
  return op;
}

/**
 * Applies a plan. Every operation must still match the data it was planned from, or nothing changes and
 * `RepairConflictError('conflict', ...)` is thrown. Returns the history row id and the operations as applied.
 */
export async function applyRepair(
  db: RepairDb,
  projectId: string,
  plan: ApplyPlan,
): Promise<{ repairId: string; ops: RepairOp[] }> {
  return db.transaction(async (tx) => {
    const at = await lockProject(tx, projectId);
    const ctx: Ctx = { projectId, at };
    const applied: RepairOp[] = [];
    const inverse: RepairOp[] = [];
    let created: string | null = null;
    for (const [i, planned] of plan.ops.entries()) {
      const op = created ? resolve(planned, created) : planned;
      const inv = await exec(tx, ctx, op, i);
      if (op.op === 'createSession' && inv.op === 'deleteSession') {
        created = inv.session.id;
        applied.push(resolve(op, created));
      } else applied.push(op);
      inverse.unshift(inv);
    }
    // The inverse is run later, from the stored row. A row that would not parse then must never be written now.
    const stored = repairOpSchema.array().safeParse(applied);
    const storedInverse = repairOpSchema.array().safeParse(inverse);
    if (!stored.success || !storedInverse.success)
      throw new RepairConflictError('conflict', 'This repair cannot be recorded, so it was not applied.');
    const [row] = await tx
      .insert(sessionRepairs)
      .values({
        projectId,
        anomalyId: plan.anomalyId,
        choice: plan.choice,
        ops: applied,
        inverse,
        actorLogin: plan.actor ?? null,
        appliedAt: sql`${at}::timestamptz`,
      })
      .returning({ id: sessionRepairs.id });
    if (!row) throw new Error('session_repairs insert returned no row');
    return { repairId: row.id, ops: applied };
  });
}

/**
 * Undoes one repair: newest first per project, and only while every field it wrote still holds the value it
 * wrote. Sessions it created, renumbered or retitled must also be unedited since (`updated_at` compared in
 * SQL, because JS dates drop microseconds). Documents and notes get the field check only: their `updated_at`
 * also moves on reading progress and note autosave, which must not block an undo.
 * `undoneBy` is who undid it, recorded on the history row (null for the system).
 */
export async function undoRepair(
  db: RepairDb,
  projectId: string,
  repairId: string,
  undoneBy?: string,
): Promise<{ inverse: RepairOp[] }> {
  return db.transaction(async (tx) => {
    const at = await lockProject(tx, projectId);
    const rows = await tx.execute<{ inverse: unknown; undone_at: string | null; newer: boolean }>(sql`
      SELECT r.inverse, r.undone_at,
        EXISTS (SELECT 1 FROM session_repairs n WHERE n.project_id = r.project_id AND n.undone_at IS NULL
                  AND (n.applied_at, n.id) > (r.applied_at, r.id)) AS newer
      FROM session_repairs r
      WHERE r.id = ${repairId}::uuid AND r.project_id = ${projectId}::uuid
      FOR UPDATE`);
    const row = rows[0];
    if (!row) throw new RepairConflictError('not_found', 'That repair no longer exists.');
    if (row.undone_at) throw new RepairConflictError('already_undone', 'That repair was already undone.');
    if (row.newer) throw new RepairConflictError('newer_repair', 'Undo the newer repair first.');
    // A corrupt row must fail here, before anything is written.
    const inverse = repairOpSchema.array().parse(row.inverse);
    const ctx: Ctx = { projectId, at, undoOf: repairId };
    for (const [i, op] of inverse.entries()) await exec(tx, ctx, op, i);
    await tx.execute(
      sql`UPDATE session_repairs SET undone_at = ${stamp(ctx)}, undone_by = ${undoneBy ?? null}
          WHERE id = ${repairId}::uuid AND project_id = ${projectId}::uuid`,
    );
    return { inverse };
  });
}
