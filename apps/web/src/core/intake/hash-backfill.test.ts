import { describe, expect, it, vi } from 'vitest';
import type { Job } from '@/db/schema';
import { createHashBackfillHandler } from './hash-backfill';

const job = { id: 'j1', payload: {} } as unknown as Job & { payload: unknown };
const ctx = (signal = new AbortController().signal) => ({
  signal,
  workerId: 'w',
  heartbeat: vi.fn(async () => true),
});

describe('hash-backfill handler', () => {
  it('passes the signal, heartbeats on each batch and logs counts only', async () => {
    const c = ctx();
    const log = vi.fn();
    const backfill = vi.fn(async (o: { signal: AbortSignal; onBatch: () => Promise<unknown> }) => {
      await o.onBatch();
      return { hashed: 3, unreadable: 1 };
    });
    await createHashBackfillHandler({ backfill, log })(job, c);
    expect(backfill.mock.calls[0]?.[0].signal).toBe(c.signal);
    expect(c.heartbeat).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('[hash-backfill] hashed=3 unreadable=1');
  });

  it('propagates an abort', async () => {
    const backfill = vi.fn(async () => {
      throw new DOMException('aborted', 'AbortError');
    });
    await expect(createHashBackfillHandler({ backfill, log: vi.fn() })(job, ctx())).rejects.toThrow(
      'aborted',
    );
  });
});
