// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// The GC handler bases its next slot on max(now, this run's own slot). Module mocks keep the queue and the
// database out of it; FILES_DIR is an empty directory so the sweep itself is a no-op.
const tmp = mkdtempSync(path.join(tmpdir(), 'gc-schedule-'));
process.env.FILES_DIR = tmp;
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const registerJobHandler = vi.fn();
const jobsEnabled = vi.fn(() => true);
vi.mock('@/core/jobs/worker', () => ({ registerJobHandler, jobsEnabled }));
const enqueue = vi.fn(async (..._args: unknown[]) => ({ id: 'j', created: true }));
vi.mock('@/core/jobs/queue', () => ({ jobQueue: () => ({ enqueue }) }));
vi.mock('@/db/client', () => ({ db: {} }));

const { registerRenderCacheGcJob } = await import('./render-cache-gc-job');

afterEach(() => {
  vi.useRealTimers();
  enqueue.mockClear();
  registerJobHandler.mockClear();
});

async function runHandler(runAfter: Date) {
  jobsEnabled.mockReturnValue(false);
  registerRenderCacheGcJob();
  const handler = registerJobHandler.mock.calls[0]?.[1] as (j: unknown, c: unknown) => Promise<void>;
  await handler({ runAfter }, { signal: new AbortController().signal });
  return enqueue.mock.calls[0]?.[2] as { runAfter: Date; dedupeKey: string };
}

describe('render cache GC: next slot', () => {
  it('is the day after a run slot that lies in the future', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T05:00:00Z'));
    const opts = await runHandler(new Date('2026-12-20T02:00:00Z'));
    expect(opts.runAfter.toISOString()).toBe('2026-12-21T02:00:00.000Z');
    expect(opts.dedupeKey).toBe('2026-12-21');
  });

  it('is the next 02:00 after now when the run slot is in the past', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T05:00:00Z'));
    const opts = await runHandler(new Date('2026-12-01T02:00:00Z'));
    expect(opts.runAfter.toISOString()).toBe('2026-12-11T02:00:00.000Z');
    expect(opts.dedupeKey).toBe('2026-12-11');
  });
});
