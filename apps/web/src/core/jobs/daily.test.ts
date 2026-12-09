// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { dailyDedupeKey, nextDailyRun, scheduleDaily } from './daily';

const iso = (d: Date) => d.toISOString();

describe('nextDailyRun', () => {
  it('is later the same day when now is before the hour', () => {
    expect(iso(nextDailyRun(new Date('2026-03-05T00:30:00Z'), 1))).toBe('2026-03-05T01:00:00.000Z');
  });
  it('is the next day when now is after the hour', () => {
    expect(iso(nextDailyRun(new Date('2026-03-05T09:00:00Z'), 1))).toBe('2026-03-06T01:00:00.000Z');
  });
  it('is strictly after: exactly at the hour rolls to the next day', () => {
    expect(iso(nextDailyRun(new Date('2026-03-05T01:00:00.000Z'), 1))).toBe('2026-03-06T01:00:00.000Z');
    expect(iso(nextDailyRun(new Date('2026-03-05T00:59:59.999Z'), 1))).toBe('2026-03-05T01:00:00.000Z');
  });
  it('rolls over month and year ends', () => {
    expect(iso(nextDailyRun(new Date('2026-01-31T05:00:00Z'), 1))).toBe('2026-02-01T01:00:00.000Z');
    expect(iso(nextDailyRun(new Date('2026-12-31T23:00:00Z'), 1))).toBe('2027-01-01T01:00:00.000Z');
  });
  it('rejects an invalid hour', () => {
    for (const h of [-1, 24, 1.5, Number.NaN]) expect(() => nextDailyRun(new Date(), h)).toThrow();
  });
});

describe('dailyDedupeKey', () => {
  it('is the slot UTC date', () => {
    expect(dailyDedupeKey(new Date('2026-03-06T01:00:00Z'))).toBe('2026-03-06');
  });
});

describe('scheduleDaily', () => {
  it('passes dedupeKey, runAfter and maxAttempts to enqueue', async () => {
    const enqueue = vi.fn(async () => ({ id: 'j1', created: true }));
    const res = await scheduleDaily({ enqueue }, 'daily-x', {
      hourUtc: 1,
      now: new Date('2026-03-05T09:00:00Z'),
      maxAttempts: 3,
    });
    expect(enqueue).toHaveBeenCalledWith(
      'daily-x',
      {},
      { dedupeKey: '2026-03-06', runAfter: new Date('2026-03-06T01:00:00Z'), maxAttempts: 3 },
    );
    expect(res).toEqual({ id: 'j1', created: true, runAfter: new Date('2026-03-06T01:00:00Z') });
  });
  it('omits maxAttempts when not given', async () => {
    const enqueue = vi.fn(async () => ({ id: 'j1', created: false }));
    await scheduleDaily({ enqueue }, 'daily-x', { hourUtc: 1, now: new Date('2026-03-05T09:00:00Z') });
    const opts = (enqueue.mock.calls[0] as unknown[])[2] as Record<string, unknown>;
    expect('maxAttempts' in opts).toBe(false);
  });
});
