import { beforeEach, describe, expect, it, vi } from 'vitest';

const registerJobHandler = vi.hoisted(() => vi.fn());
const enqueue = vi.hoisted(() => vi.fn());

vi.mock('@/core/jobs/worker', () => ({ registerJobHandler }));
vi.mock('@/core/jobs/queue', () => ({ jobQueue: () => ({ enqueue }) }));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('@/core/intake/dedupe', () => ({ backfillContentHashes: vi.fn() }));

import { registerHashBackfillJob } from './hash-backfill-job';

describe('registerHashBackfillJob', () => {
  beforeEach(() => {
    registerJobHandler.mockReset();
    enqueue.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('registers the handler and queues one deduped run', () => {
    enqueue.mockResolvedValue({ id: 'j', created: true });
    registerHashBackfillJob();
    expect(registerJobHandler).toHaveBeenCalledWith('hash-backfill', expect.any(Function));
    expect(enqueue).toHaveBeenCalledWith('hash-backfill', {}, { dedupeKey: 'hash-backfill', maxAttempts: 3 });
  });

  it('warns with the error name only when enqueue fails', async () => {
    enqueue.mockRejectedValue(new TypeError('secret detail'));
    registerHashBackfillJob();
    await new Promise((r) => setTimeout(r, 0));
    expect(console.warn).toHaveBeenCalledWith('[hash-backfill] enqueue failed', 'TypeError');
  });
});
