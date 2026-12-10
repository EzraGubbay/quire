import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';

export const CHANGE_LOG_RETENTION_DAYS = 30;

/**
 * Delete change_log rows older than the retention window, always keeping the newest row so the feed's head
 * cursor survives pruning. Uses the database clock. Returns how many rows were removed.
 */
export async function pruneChangeLog(db: Db): Promise<number> {
  const rows = await db.execute(sql`
    DELETE FROM change_log
    WHERE created_at < now() - (${CHANGE_LOG_RETENTION_DAYS}::int * interval '1 day')
      AND id < (SELECT max(id) FROM change_log)
    RETURNING 1
  `);
  return rows.length;
}
