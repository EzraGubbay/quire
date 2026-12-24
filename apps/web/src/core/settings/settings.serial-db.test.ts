// @vitest-environment node
// Settings writes that COMMIT, against a real, migrated Postgres. Opt-in, and it must run serially (never in
// parallel with other DB test files, which assume the shared settings row only changes inside rolled-back
// transactions):
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run serial-db --no-file-parallelism
// The file name deliberately falls outside the `db.integration` filter. Every case restores exactly what it wrote.
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { settings } from '@/db/schema';
import {
  getExtractionMcpMode,
  getExtractionPagesState,
  setExtractionMcpMode,
  setExtractionPagesMode,
} from '../extraction/settings';
import { mergeSettingsKey, setSettingsKey } from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;

type Data = Record<string, unknown>;
const readRow = async () => (await db.select().from(settings).where(eq(settings.id, 1)))[0];

describe.skipIf(!run)('committed settings writes (serial)', () => {
  let before: Awaited<ReturnType<typeof readRow>>;
  beforeAll(async () => {
    before = await readRow();
  });
  afterAll(async () => {
    expect((await readRow())?.data).toEqual(before?.data);
    await getSql().end();
  });

  // #180: writers of different keys must not drop each other's update. The lost update only shows across
  // separate connections, so this commits.
  it('both of two concurrent writes of different keys survive', async () => {
    const probe = `probe${process.pid}${Date.now()}`;
    // A fresh database has no row yet; create it so the race is between two updates, not two inserts.
    if (!before) await setSettingsKey(db, 'extraction', {});
    try {
      for (let i = 0; i < 30; i++) {
        const mode = i % 2 ? 'v2' : 'legacy';
        await Promise.all([
          setExtractionMcpMode(db, mode, { by: 'user-a' }),
          mergeSettingsKey(db, probe, { n: i }),
        ]);
        const data = ((await readRow())?.data as Data | undefined) ?? {};
        expect(await getExtractionMcpMode(db)).toBe(mode);
        expect(data[probe]).toEqual({ n: i });
      }
    } finally {
      const prior = (before?.data as Data | undefined)?.extraction;
      if (prior === undefined)
        await db.execute(sql`update settings set data = data - 'extraction' where id = 1`);
      else await setSettingsKey(db, 'extraction', prior);
      await db.execute(sql`update settings set data = data - ${probe}::text where id = 1`);
      if (!before) await db.delete(settings).where(eq(settings.id, 1));
    }
  });

  it('the pages switch is recorded next to the MCP switch without replacing it', async () => {
    const prior = (before?.data as Data | undefined)?.extraction;
    try {
      await setExtractionMcpMode(db, 'v2', { by: 'user-a' });
      await setExtractionPagesMode(db, 'v2', { by: 'user-b', at: new Date('2026-12-01T10:00:00Z') });
      expect(await getExtractionMcpMode(db)).toBe('v2');
      expect(await getExtractionPagesState(db)).toEqual({
        mode: 'v2',
        changedBy: 'user-b',
        changedAt: '2026-12-01T10:00:00.000Z',
      });
      await setExtractionPagesMode(db, 'legacy', { by: 'user-b' });
      expect((await getExtractionPagesState(db)).mode).toBe('legacy');
      await expect(setExtractionPagesMode(db, 'x' as never, { by: 'user-b' })).rejects.toThrow(RangeError);
      await expect(setExtractionPagesMode(db, 'v2', { by: '' })).rejects.toThrow(RangeError);
    } finally {
      if (prior === undefined)
        await db.execute(sql`update settings set data = data - 'extraction' where id = 1`);
      else await setSettingsKey(db, 'extraction', prior);
      if (!before) await db.delete(settings).where(eq(settings.id, 1));
    }
  });
});
