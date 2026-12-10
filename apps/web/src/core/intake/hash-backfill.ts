// The `hash-backfill` job: gives documents that predate hashing a content_hash, so duplicate detection no longer has
// to read their files on the request path. The handler takes its work as a dep so it unit-tests without a database.
import type { JobHandler } from '@/core/jobs/worker';

export const HASH_BACKFILL_JOB = 'hash-backfill';

export interface HashBackfillDeps {
  backfill(opts: {
    signal: AbortSignal;
    onBatch: () => Promise<unknown>;
  }): Promise<{ hashed: number; unreadable: number }>;
  log(message: string): void;
}

export function createHashBackfillHandler(deps: HashBackfillDeps): JobHandler {
  return async (_job, ctx) => {
    const { hashed, unreadable } = await deps.backfill({
      signal: ctx.signal,
      onBatch: () => ctx.heartbeat(),
    });
    // Counts only: never paths or titles.
    deps.log(`[hash-backfill] hashed=${hashed} unreadable=${unreadable}`);
  };
}
