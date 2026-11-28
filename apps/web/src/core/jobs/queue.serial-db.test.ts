// @vitest-environment node
// The jobs queue cases that COMMIT to the shared settings row (setJobsPaused), against a real, migrated
// Postgres. Opt-in, and it must run serially (never in parallel with other DB test files, which assume the
// settings row only changes inside rolled-back transactions):
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run serial-db --no-file-parallelism
// Every case restores the settings row to exactly what it found, and every job row belongs to this run.
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { jobs, settings } from '@/db/schema';
import { jobsPaused, setJobsPaused } from './pause';
import { jobQueue } from './queue';
import { createJobWorker } from './worker';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const type = (name: string) => `it-${RUN}-${name}`;
const q = jobQueue(db);
const row = async (id: string) => {
  const [r] = await db.select().from(jobs).where(eq(jobs.id, id));
  if (!r) throw new Error(`no job ${id}`);
  return r;
};

afterEach(async () => {
  if (run) await db.execute(sql`delete from jobs where type like ${`it-${RUN}-%`}`);
});
afterAll(async () => {
  if (run) await getSql().end();
});

describe.skipIf(!run)('jobs queue settings-row cases (serial)', () => {
  it('pause flag round-trips and keeps the other settings keys', async () => {
    const [before] = await db.select().from(settings).where(eq(settings.id, 1));
    const snapshot = (before?.data ?? {}) as Record<string, unknown>;
    try {
      await setJobsPaused(db, true);
      expect(await jobsPaused(db)).toBe(true);
      const [mid] = await db.select().from(settings).where(eq(settings.id, 1));
      const { jobs: midJobs, ...rest } = (mid?.data ?? {}) as Record<string, unknown>;
      const { jobs: _prev, ...restBefore } = snapshot;
      expect(rest).toEqual(restBefore);
      expect(midJobs).toMatchObject({ paused: true });
      await setJobsPaused(db, false);
      expect(await jobsPaused(db)).toBe(false);
    } finally {
      if (before) await db.update(settings).set({ data: snapshot }).where(eq(settings.id, 1));
      else await db.delete(settings).where(eq(settings.id, 1));
    }
  });

  it('worker: runs a due job to done, and leaves it queued while paused', async () => {
    const t = type('worker');
    const handler = vi.fn(async () => {});
    const { id } = await q.enqueue(t, { hello: 'world' });
    const worker = createJobWorker({
      queue: q,
      paused: () => jobsPaused(db),
      handlers: new Map([[t, handler]]),
    });
    const [before] = await db.select().from(settings).where(eq(settings.id, 1));
    const snapshot = (before?.data ?? {}) as Record<string, unknown>;
    try {
      await setJobsPaused(db, true);
      expect(await worker.tick()).toBe('paused');
      expect((await row(id)).status).toBe('queued');
      await setJobsPaused(db, false);
      expect(await worker.tick()).toBe('ran');
      expect(handler).toHaveBeenCalledWith(
        expect.objectContaining({ id, payload: { hello: 'world' } }),
        expect.anything(),
      );
      expect((await row(id)).status).toBe('done');
    } finally {
      if (before) await db.update(settings).set({ data: snapshot }).where(eq(settings.id, 1));
      else await db.delete(settings).where(eq(settings.id, 1));
    }
  });
});
