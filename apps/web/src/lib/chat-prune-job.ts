// Daily prune of stale empty (message-less) chat threads on the durable jobs queue. The boot-time prune in
// instrumentation.ts stays; this keeps a long-lived server clean without a restart. The handler schedules the next
// slot first, then prunes, so a failing prune still keeps the chain alive and a retry re-schedules as a no-op.
import { scheduleDaily } from '@/core/jobs/daily';
import { jobQueue } from '@/core/jobs/queue';
import { type JobHandler, jobsEnabled, registerJobHandler } from '@/core/jobs/worker';
import { db } from '@/db/client';
import { pruneEmptyThreads } from './chat';

export const PRUNE_EMPTY_THREADS_JOB = 'prune-empty-threads';
/** 01:00 UTC: night in Israel, clear of the 03:15 UTC backup cron. */
export const PRUNE_HOUR_UTC = 1;
const MAX_ATTEMPTS = 3;

export interface PruneJobDeps {
  prune(): Promise<number>;
  scheduleNext(): Promise<unknown>;
  log(msg: string): void;
}

export function createPruneEmptyThreadsHandler(deps: PruneJobDeps): JobHandler {
  return async (_job, ctx) => {
    if (ctx.signal.aborted) throw new Error('prune-empty-threads aborted');
    await deps.scheduleNext();
    const removed = await deps.prune();
    if (removed > 0) deps.log(`[chat] daily prune removed ${removed} empty chat(s)`);
  };
}

const scheduleNext = () =>
  scheduleDaily(jobQueue(db), PRUNE_EMPTY_THREADS_JOB, {
    hourUtc: PRUNE_HOUR_UTC,
    maxAttempts: MAX_ATTEMPTS,
  });

export function registerPruneEmptyThreadsJob(): void {
  registerJobHandler(
    PRUNE_EMPTY_THREADS_JOB,
    createPruneEmptyThreadsHandler({
      prune: pruneEmptyThreads,
      scheduleNext,
      log: (msg) => console.warn(msg),
    }),
  );
  if (!jobsEnabled()) return;
  scheduleNext().catch((err) =>
    console.warn('[chat] prune schedule failed', (err as Error)?.name ?? 'Error'),
  );
}
