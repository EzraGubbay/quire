// Daily prune of the course change feed (change_log) on the durable jobs queue. The handler schedules the next
// slot first, then prunes, so a failing prune still keeps the chain alive and a retry re-schedules as a no-op.

import { pruneChangeLog } from '@/core/changes/prune';
import type { JobHandler } from '@/core/jobs/worker';
import { db } from '@/db/client';
import { registerDailyJob, type ScheduleNext } from '@/lib/daily-job';

export const PRUNE_CHANGE_LOG_JOB = 'prune-change-log';
/** 00:00 UTC: before the 01:00 thread prune, the 02:00 GC and the 03:15 backup. */
export const PRUNE_CHANGE_LOG_HOUR_UTC = 0;

export interface PruneChangeLogDeps {
  prune(): Promise<number>;
  scheduleNext: ScheduleNext;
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

export function registerPruneChangeLogJob(): void {
  registerDailyJob(PRUNE_CHANGE_LOG_JOB, {
    hourUtc: PRUNE_CHANGE_LOG_HOUR_UTC,
    failText: '[changes] prune schedule failed',
    handler: (scheduleNext) =>
      createPruneChangeLogHandler({
        prune: () => pruneChangeLog(db),
        scheduleNext,
        log: (msg) => console.warn(msg),
      }),
  });
}
