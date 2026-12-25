// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { JobHandler } from '@/core/jobs/worker';
import { createOwnerBackfillHandler, nextHourlyRun } from './owner-backfill-job';

const job = (runAfter: Date) => ({ runAfter }) as Parameters<JobHandler>[0];

describe('owner backfill job', () => {
  it('runs on the next whole hour', () => {
    expect(nextHourlyRun(new Date('2026-01-01T09:00:00Z')).toISOString()).toBe('2026-01-01T10:00:00.000Z');
    expect(nextHourlyRun(new Date('2026-01-01T23:59:59Z')).toISOString()).toBe('2026-01-02T00:00:00.000Z');
  });

  it('schedules the next slot before it runs, so a failure keeps the chain alive', async () => {
    const calls: string[] = [];
    const handler = createOwnerBackfillHandler({
      scheduleNext: async () => calls.push('schedule'),
      run: async () => {
        calls.push('run');
        throw new Error('db down');
      },
    });
    const ctx = { signal: new AbortController().signal } as never;
    await expect(handler(job(new Date()), ctx)).rejects.toThrow('db down');
    expect(calls).toEqual(['schedule', 'run']);
  });

  it('does nothing when aborted', async () => {
    const run = vi.fn(async () => {});
    const handler = createOwnerBackfillHandler({ scheduleNext: async () => {}, run });
    const abort = new AbortController();
    abort.abort();
    await expect(handler(job(new Date()), { signal: abort.signal } as never)).rejects.toThrow('aborted');
    expect(run).not.toHaveBeenCalled();
  });
});
