// @vitest-environment node
// scheduleDaily against a real, migrated Postgres. Opt-in like queue.db.integration.test.ts:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run src/core/jobs/daily
// Every row belongs to this run (unique job type) and is deleted afterwards.
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { scheduleDaily } from './daily';
import { jobQueue } from './queue';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const type = `test-daily-${randomUUID().slice(0, 8)}`;
const q = jobQueue(db);

afterEach(async () => {
  if (run) await db.execute(sql`delete from jobs where type = ${type}`);
});
afterAll(async () => {
  if (run) await getSql().end();
});

describe.skipIf(!run)('scheduleDaily (real Postgres)', () => {
  it('is idempotent for one slot', async () => {
    const now = new Date('2020-01-01T09:00:00Z');
    const a = await scheduleDaily(q, type, { hourUtc: 1, now, maxAttempts: 3 });
    const b = await scheduleDaily(q, type, { hourUtc: 1, now, maxAttempts: 3 });
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.id).toBe(a.id);
  });

  it('a finished slot does not block the next one', async () => {
    const now = new Date('2020-01-01T09:00:00Z');
    const a = await scheduleDaily(q, type, { hourUtc: 1, now });
    const claimed = await q.claimNext('w1', [type]);
    expect(claimed?.id).toBe(a.id);
    expect(await q.complete(a.id, 'w1')).toBe(true);
    const next = await scheduleDaily(q, type, { hourUtc: 1, now: a.runAfter });
    expect(next.created).toBe(true);
    expect(next.id).not.toBe(a.id);
    expect(next.runAfter.toISOString()).toBe('2020-01-03T01:00:00.000Z');
  });
});
