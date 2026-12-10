// Daily prune of the course change feed (change_log) on the durable jobs queue. The handler schedules the next
// slot first, then prunes, so a failing prune still keeps the chain alive and a retry re-schedules as a no-op.
import { pruneChangeLog } from '@/core/changes/prune';
import { scheduleDaily } from '@/core/jobs/daily';
import { jobQueue } from '@/core/jobs/queue';
import { type JobHandler, jobsEnabled, registerJobHandler } from '@/core/jobs/worker';
import { db } from '@/db/client';

export const PRUNE_CHANGE_LOG_JOB = 'prune-change-log';
/** 00:00 UTC: before the 01:00 thread prune, the 02:00 GC and the 03:15 backup. */
export const PRUNE_CHANGE_LOG_HOUR_UTC = 0;
const MAX_ATTEMPTS = 3;

export interface PruneChangeLogDeps {
  prune(): Promise<number>;
  scheduleNext(slot?: Date): Promise<unknown>;
  log(msg: string): void;
}

export function createPruneChangeLogHandler(deps: PruneChangeLogDeps): JobHandler {
  return async (job, ctx) => {
    if (ctx.signal.aborted) throw new Error('prune-change-log aborted');
    await deps.scheduleNext(job.runAfter);
    const removed = await deps.prune();
    if (removed > 0) deps.log(`[changes] daily prune removed ${removed} change row(s)`);
  };
}

// Base the next slot on this run's own slot too, so a clock stepped back cannot re-pick the same slot.
const scheduleNext = (slot?: Date) =>
  scheduleDaily(jobQueue(db), PRUNE_CHANGE_LOG_JOB, {
    hourUtc: PRUNE_CHANGE_LOG_HOUR_UTC,
    now: new Date(Math.max(Date.now(), slot?.getTime() ?? 0)),
    maxAttempts: MAX_ATTEMPTS,
  });

export function registerPruneChangeLogJob(): void {
  registerJobHandler(
    PRUNE_CHANGE_LOG_JOB,
    createPruneChangeLogHandler({
      prune: () => pruneChangeLog(db),
      scheduleNext,
      log: (msg) => console.warn(msg),
    }),
  );
  if (!jobsEnabled()) return;
  scheduleNext().catch((err) =>
    console.warn('[changes] prune schedule failed', (err as Error)?.name ?? 'Error'),
  );
}
