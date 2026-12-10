import { asc, gt, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { changeLog } from '@/db/schema';

export const CHANGES_DEFAULT_LIMIT = 200;
export const CHANGES_MAX_LIMIT = 1000;

/**
 * `epoch` identifies the change_log incarnation: a 31-bit hash of the table oid and the cluster's system
 * identifier. A pg_dump restore recreates the table, and two clusters restored from one dump share oids but not
 * system identifiers. The cursor format is unchanged, so a cursor minted before this hash simply mismatches and resets.
 */
export type Cursor = { epoch: number; id: number };

export type ChangeRow = {
  seq: number;
  entity: string;
  entityId: string;
  courseId: string;
  courseSlug: string;
  op: 'upsert' | 'delete';
  changedAt: Date;
};

const CURSOR_RE = /^(\d{1,10})\.(\d{1,15})$/;

/** Strict parse of the opaque `<epoch>.<id>` cursor; null when malformed. */
export function parseCursor(raw: string): Cursor | null {
  const m = CURSOR_RE.exec(raw);
  if (!m) return null;
  const epoch = Number(m[1]);
  const id = Number(m[2]);
  if (!Number.isSafeInteger(epoch) || !Number.isSafeInteger(id)) return null;
  return { epoch, id };
}

export const formatCursor = (c: Cursor): string => `${c.epoch}.${c.id}`;

/**
 * A cursor must reset when it is absent, from another table incarnation, ahead of the head (rewound or restored),
 * or older than the oldest retained row minus one (pruned past it). `oldest - 1` itself is still contiguous.
 */
export function needsReset(
  since: Cursor | undefined,
  s: { epoch: number; head: number; oldest: number | null },
): boolean {
  if (!since) return true;
  if (since.epoch !== s.epoch) return true;
  if (since.id > s.head) return true;
  if (s.oldest !== null && since.id < s.oldest - 1) return true;
  return false;
}

export async function readChanges(
  db: Db,
  opts: { since?: Cursor; limit: number },
): Promise<{ changes: ChangeRow[]; next: string; reset: boolean; hasMore: boolean }> {
  // One REPEATABLE READ snapshot for the state read and the page read, so a prune committing in between cannot
  // make the page disagree with the reset decision taken from the state.
  return db.transaction(
    async (tx) => {
      const [state] = await tx.execute<{ epoch: string; head: string; oldest: string | null }>(sql`
        SELECT (hashtextextended(
                 (SELECT system_identifier::text FROM pg_control_system()) || ':' || 'public.change_log'::regclass::oid::text,
                 0) & 2147483647)::text AS epoch,
               coalesce(max(id), 0)::text AS head,
               min(id)::text AS oldest
        FROM change_log
      `);
      if (!state) throw new Error('change_log state unavailable');
      const epoch = Number(state.epoch);
      const head = Number(state.head);
      const oldest = state.oldest === null ? null : Number(state.oldest);
      if (needsReset(opts.since, { epoch, head, oldest })) {
        return { changes: [], next: formatCursor({ epoch, id: head }), reset: true, hasMore: false };
      }
      const since = opts.since as Cursor;
      const rows = await tx
        .select()
        .from(changeLog)
        .where(gt(changeLog.id, since.id))
        .orderBy(asc(changeLog.id))
        .limit(opts.limit + 1);
      const hasMore = rows.length > opts.limit;
      const page = hasMore ? rows.slice(0, opts.limit) : rows;
      const last = page.at(-1);
      return {
        changes: page.map((r) => ({
          seq: r.id,
          entity: r.entity,
          entityId: r.entityId,
          courseId: r.projectId,
          courseSlug: r.courseSlug,
          op: r.op,
          changedAt: r.createdAt,
        })),
        next: formatCursor({ epoch, id: last ? last.id : since.id }),
        reset: false,
        hasMore,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
