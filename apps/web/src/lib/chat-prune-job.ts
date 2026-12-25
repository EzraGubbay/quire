// Daily prune of stale empty (message-less) chat threads on the durable jobs queue. The boot-time prune in
// instrumentation.ts stays; this keeps a long-lived server clean without a restart. The handler schedules the next
// slot first, then prunes, so a failing prune still keeps the chain alive and a retry re-schedules as a no-op.

import type { JobHandler } from '@/core/jobs/worker';
import { registerDailyJob, type ScheduleNext } from '@/lib/daily-job';
import { pruneEmptyThreads } from './chat';

export const PRUNE_EMPTY_THREADS_JOB = 'prune-empty-threads';
/** 01:00 UTC: night in Israel, clear of the 03:15 UTC backup cron. */
export const PRUNE_HOUR_UTC = 1;

export interface PruneJobDeps {
  prune(): Promise<number>;
  scheduleNext: ScheduleNext;
  log(msg: string): void;
}

export function createPruneEmptyThreadsHandler(deps: PruneJobDeps): JobHandler {
  return async (job, ctx) => {
    if (ctx.signal.aborted) throw new Error('prune-empty-threads aborted');
    await deps.scheduleNext(job.runAfter);
    const removed = await deps.prune();
    if (removed > 0) deps.log(`[chat] daily prune removed ${removed} empty chat(s)`);
  };
}

export function registerPruneEmptyThreadsJob(): void {
  registerDailyJob(PRUNE_EMPTY_THREADS_JOB, {
    hourUtc: PRUNE_HOUR_UTC,
    failText: '[chat] prune schedule failed',
    handler: (scheduleNext) =>
      createPruneEmptyThreadsHandler({
        prune: pruneEmptyThreads,
        scheduleNext,
        log: (msg) => console.warn(msg),
      }),
  });
}
