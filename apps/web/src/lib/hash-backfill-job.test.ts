import { beforeEach, describe, expect, it, vi } from 'vitest';

const registerJobHandler = vi.hoisted(() => vi.fn());
const enqueue = vi.hoisted(() => vi.fn());
const jobsEnabled = vi.hoisted(() => vi.fn(() => true));

vi.mock('@/core/jobs/worker', () => ({ registerJobHandler, jobsEnabled }));
vi.mock('@/core/jobs/queue', () => ({ jobQueue: () => ({ enqueue }) }));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('@/core/intake/dedupe', () => ({ backfillContentHashes: vi.fn() }));

import { registerHashBackfillJob } from './hash-backfill-job';

describe('registerHashBackfillJob', () => {
  beforeEach(() => {
    registerJobHandler.mockReset();
    enqueue.mockReset();
    jobsEnabled.mockReturnValue(true);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('registers the handler and queues one deduped run', () => {
    enqueue.mockResolvedValue({ id: 'j', created: true });
    registerHashBackfillJob();
    expect(registerJobHandler).toHaveBeenCalledWith('hash-backfill', expect.any(Function));
    expect(enqueue).toHaveBeenCalledWith('hash-backfill', {}, { dedupeKey: 'hash-backfill', maxAttempts: 3 });
  });

  it('registers but does not enqueue when jobs are disabled', () => {
    jobsEnabled.mockReturnValue(false);
    registerHashBackfillJob();
    expect(registerJobHandler).toHaveBeenCalledOnce();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('warns with the error name only when enqueue fails', async () => {
    enqueue.mockRejectedValue(new TypeError('secret detail'));
    registerHashBackfillJob();
    await new Promise((r) => setTimeout(r, 0));
    expect(console.warn).toHaveBeenCalledWith('[hash-backfill] enqueue failed', 'TypeError');
  });
});
