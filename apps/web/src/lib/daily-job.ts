// Wiring shared by the daily maintenance jobs: register the handler, then seed the first slot at boot.
import { scheduleDaily } from '@/core/jobs/daily';
import { jobQueue } from '@/core/jobs/queue';
import { type JobHandler, jobsEnabled, registerJobHandler } from '@/core/jobs/worker';
import { db } from '@/db/client';

export type ScheduleNext = (slot?: Date) => Promise<unknown>;

export function registerDailyJob(
  type: string,
  opts: { hourUtc: number; failText: string; handler: (scheduleNext: ScheduleNext) => JobHandler },
): void {
  // Base the next slot on this run's own slot too, so a clock stepped back cannot re-pick the same slot.
  const scheduleNext: ScheduleNext = (slot) =>
    scheduleDaily(jobQueue(db), type, {
      hourUtc: opts.hourUtc,
      now: new Date(Math.max(Date.now(), slot?.getTime() ?? 0)),
      maxAttempts: 3,
    });
  registerJobHandler(type, opts.handler(scheduleNext));
  if (!jobsEnabled()) return;
  scheduleNext().catch((err) => console.warn(opts.failText, (err as Error)?.name ?? 'Error'));
}
