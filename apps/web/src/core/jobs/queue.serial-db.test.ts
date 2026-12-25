// @vitest-environment node
// The jobs queue case that COMMITS to the shared settings row (setJobsPaused), against a real, migrated
// Postgres. Opt-in, and it must run serially (never in parallel with other DB test files, which assume the
// settings row only changes inside rolled-back transactions):
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run serial-db --no-file-parallelism
// The case restores the settings row to exactly what it found. The worker's paused branch is covered by
// worker.test.ts, and a real worker running a job to done by grading.db.integration.test.ts.
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { settings } from '@/db/schema';
import { jobsPaused, setJobsPaused } from './pause';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;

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
});
