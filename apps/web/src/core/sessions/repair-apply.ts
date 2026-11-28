/**
 * Applies and undoes session repairs against the database.
 *
 * One transaction per call, under a per-project advisory lock, so repairs and undos of one course never
 * interleave. Every operation is a compare-and-set on the value the plan was built from, scoped to the
 * project: if any row no longer matches, nothing is written and the whole transaction rolls back
 * (the history row included).
 *
 * Takes the database handle as an argument and imports nothing from Next, so it stays in core.
 */
import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { sessionRepairs } from '@/db/schema';
import { NEW_SESSION, type RepairChoice, type RepairOp, repairOpSchema, type SessionPtr } from './repair-ops';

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
  /** Set while undoing: sessions the repair touched must not have been edited since it was applied. */
  undoOf?: string;
}

const uuidOrNull = (id: string | null | undefined) => sql`${id ?? null}::uuid`;
const lockProject = (tx: Tx, projectId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`session_repairs:${projectId}`}, 0))`);

/** The session `updated_at` guard used while undoing; the second branch allows a session this undo already wrote. */
const untouched = (ctx: Ctx) =>
  ctx.undoOf
    ? sql` AND (updated_at = (SELECT applied_at FROM session_repairs WHERE id = ${ctx.undoOf}::uuid) OR updated_at = now())`
    : sql``;

const ptrText = (p: SessionPtr | null): string => (p ? p.label : 'no session');

/** Runs one operation as a compare-and-set and returns its inverse. Throws `conflict` on a miss. */
async function exec(tx: Tx, ctx: Ctx, op: RepairOp, index: number): Promise<RepairOp> {
  const p = ctx.projectId;
  const miss = (message: string): never => {
    throw new RepairConflictError('conflict', message, index);
  };
  switch (op.op) {
    case 'moveDoc': {
      const rows = await tx.execute(sql`
        UPDATE documents SET session_id = ${uuidOrNull(op.to?.id)}, updated_at = now()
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
        UPDATE notes SET session_id = ${uuidOrNull(op.to?.id)}, updated_at = now()
        WHERE id = ${op.noteId}::uuid AND project_id = ${p}::uuid
          AND session_id IS NOT DISTINCT FROM ${uuidOrNull(op.from?.id)}
          AND (${uuidOrNull(op.to?.id)} IS NULL
               OR EXISTS (SELECT 1 FROM sessions WHERE id = ${uuidOrNull(op.to?.id)} AND project_id = ${p}::uuid))
        RETURNING id`);
      if (rows.length === 0) miss(`The note '${op.noteTitle}' is no longer in ${ptrText(op.from)}.`);
      return { ...op, from: op.to, to: op.from };
    }
    case 'retitleDoc': {
      const rows = await tx.execute(sql`
        UPDATE documents SET title = ${op.to}, updated_at = now()
        WHERE id = ${op.docId}::uuid AND project_id = ${p}::uuid AND title = ${op.from}
        RETURNING id`);
      if (rows.length === 0)
        miss(`'${op.docName}' was renamed after the repair; its title is no longer '${op.from}'.`);
      return { ...op, from: op.to, to: op.from };
    }
    case 'createSession': {
      const rows = await tx.execute<{ id: string }>(sql`
        INSERT INTO sessions (project_id, kind, number, title, date)
        SELECT ${p}::uuid, ${op.session.kind}::session_kind, ${op.number}, ${op.title}, NULL
        WHERE NOT EXISTS (
          SELECT 1 FROM sessions WHERE project_id = ${p}::uuid AND kind = ${op.session.kind}::session_kind AND number = ${op.number})
        RETURNING id`);
      const id = rows[0]?.id;
      if (!id) return miss(`${op.session.label} already exists now.`);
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
      const rows = await tx.execute(sql`
        UPDATE sessions SET number = ${op.to}, updated_at = now()
        WHERE id = ${op.session.id}::uuid AND project_id = ${p}::uuid
          AND kind = ${op.session.kind}::session_kind AND number = ${op.from}${noDup}${untouched(ctx)}
        RETURNING id`);
      if (rows.length === 0)
        miss(`${op.session.label} changed after the repair, or number ${op.to} is taken.`);
      return { ...op, from: op.to, to: op.from, restore: true };
    }
    case 'retitleSession': {
      const rows = await tx.execute(sql`
        UPDATE sessions SET title = ${op.to}, updated_at = now()
        WHERE id = ${op.session.id}::uuid AND project_id = ${p}::uuid AND title = ${op.from}${untouched(ctx)}
        RETURNING id`);
      if (rows.length === 0) miss(`${op.session.label} was edited after the repair.`);
      return { ...op, from: op.to, to: op.from };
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
          AND NOT EXISTS (SELECT 1 FROM notes WHERE session_id = ${op.session.id}::uuid)${untouched(ctx)}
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
        if (err instanceof RepairConflictError) throw err;
        return miss(`Cannot restore ${label}: a session with that id already exists.`);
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
    await lockProject(tx, projectId);
    const ctx: Ctx = { projectId };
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
    const [row] = await tx
      .insert(sessionRepairs)
      .values({
        projectId,
        anomalyId: plan.anomalyId,
        choice: plan.choice,
        ops: applied,
        inverse,
        actorLogin: plan.actor ?? null,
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
 */
export async function undoRepair(
  db: RepairDb,
  projectId: string,
  repairId: string,
): Promise<{ inverse: RepairOp[] }> {
  return db.transaction(async (tx) => {
    await lockProject(tx, projectId);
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
    const ctx: Ctx = { projectId, undoOf: repairId };
    for (const [i, op] of inverse.entries()) await exec(tx, ctx, op, i);
    await tx.execute(sql`UPDATE session_repairs SET undone_at = now() WHERE id = ${repairId}::uuid`);
    return { inverse };
  });
}
