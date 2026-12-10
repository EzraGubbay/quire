// Daily slot scheduling on the durable queue. A daily job reschedules itself: its handler first enqueues the
// next slot, then does its work, so one live row exists per slot and a retried attempt re-runs the schedule as a
// no-op. If the chain ever dies, the next boot seeds it again. The dedupe key is the slot's UTC date, so the
// `jobs_dedupe_live_uq` partial unique index makes boot-time scheduling idempotent across restarts and deploys;
// finished rows do not block the next slot. `runAfter` comes from the app clock (the queue otherwise uses the
// database clock): same host, NTP-synced, so the skew is irrelevant at a daily cadence.
import type { JobQueue } from './queue';

/** The first `hourUtc:00:00.000Z` strictly after `now`. */
export function nextDailyRun(now: Date, hourUtc: number): Date {
  if (!Number.isInteger(hourUtc) || hourUtc < 0 || hourUtc > 23)
    throw new Error('nextDailyRun: hourUtc must be an integer 0-23');
  const slot = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc);
  return new Date(slot > now.getTime() ? slot : slot + 24 * 60 * 60_000);
}

/** `YYYY-MM-DD` of the slot's UTC date. */
export function dailyDedupeKey(runAt: Date): string {
  return runAt.toISOString().slice(0, 10);
}

/** Enqueue the next daily slot of `type` (a no-op when that slot is already live). */
export async function scheduleDaily(
  queue: Pick<JobQueue, 'enqueue'>,
  type: string,
  opts: { hourUtc: number; now?: Date; maxAttempts?: number },
): Promise<{ id: string; created: boolean; runAfter: Date }> {
  const runAfter = nextDailyRun(opts.now ?? new Date(), opts.hourUtc);
  const res = await queue.enqueue(
    type,
    {},
    {
      dedupeKey: dailyDedupeKey(runAfter),
      runAfter,
      ...(opts.maxAttempts !== undefined ? { maxAttempts: opts.maxAttempts } : {}),
    },
  );
  return { ...res, runAfter };
}
