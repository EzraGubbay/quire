import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';

export const CHANGE_LOG_RETENTION_DAYS = 30;

/**
 * Delete the contiguous prefix of change_log that is older than the retention window, always keeping the newest
 * row so the feed's head cursor survives pruning. `created_at` is the transaction start, not the commit order, so
 * a row with an old timestamp can sit after a recent one in id order; deleting by age alone would punch a hole
 * in the middle of the log that a reader would skip without a reset. Rows are therefore removed only below the
 * lowest id that is still inside the window (or below the head when nothing is). Uses the database clock.
 * Returns how many rows were removed.
 */
export async function pruneChangeLog(db: Db): Promise<number> {
  const rows = await db.execute(sql`
    DELETE FROM change_log
    WHERE id < coalesce(
            (SELECT min(id) FROM change_log
              WHERE created_at >= now() - (${CHANGE_LOG_RETENTION_DAYS}::int * interval '1 day')),
            (SELECT max(id) FROM change_log))
      AND id < (SELECT max(id) FROM change_log)
    RETURNING 1
  `);
  return rows.length;
}
