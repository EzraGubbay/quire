// @vitest-environment node
// extraction.mcp setting against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Settings row 1 is shared with other test files running in parallel, so every case runs inside a transaction
// that is rolled back: the row lock serializes against them and nothing leaks.
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { settings } from '@/db/schema';
import { mergeSettingsKey, setSettingsKey } from '../settings/store';
import { getExtractionMcpMode, setExtractionMcpMode } from './settings';
import type { ExtractionDb } from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;

type Data = Record<string, unknown>;
const readRow = async (d: ExtractionDb) => (await d.select().from(settings).where(eq(settings.id, 1)))[0];
async function seed(tx: ExtractionDb, patch: (cur: Data) => Data): Promise<void> {
  const row = await readRow(tx);
  const data = patch((row?.data as Data | undefined) ?? {});
  if (row) await tx.update(settings).set({ data }).where(eq(settings.id, 1));
  else await tx.insert(settings).values({ id: 1, data });
}
/** Run `fn` in a transaction and roll it back; `fn` records what it observed in outer variables. */
const rolledBack = (fn: (tx: ExtractionDb) => Promise<void>) =>
  expect(
    db.transaction(async (tx) => {
      await fn(tx);
      tx.rollback();
    }),
  ).rejects.toThrow();

describe.skipIf(!run)('extraction.mcp setting (integration)', () => {
  const before = run ? readRow(db) : Promise.resolve(undefined);
  afterAll(async () => {
    expect((await readRow(db))?.data).toEqual((await before)?.data);
    await getSql().end();
  });

  it('defaults to legacy', async () => {
    let mode: string | undefined;
    await rolledBack(async (tx) => {
      await seed(tx, ({ extraction: _drop, ...rest }) => rest);
      mode = await getExtractionMcpMode(tx);
    });
    expect(mode).toBe('legacy');
  });

  it('round-trips and keeps sibling keys', async () => {
    const seen: Array<string | undefined> = [];
    let data: Data = {};
    await rolledBack(async (tx) => {
      await seed(tx, (cur) => ({ ...cur, debug: true, extraction: { other: 1 } }));
      await setExtractionMcpMode(tx, 'v2');
      seen.push(await getExtractionMcpMode(tx));
      data = ((await readRow(tx))?.data as Data) ?? {};
      await setExtractionMcpMode(tx, 'legacy');
      seen.push(await getExtractionMcpMode(tx));
    });
    expect(seen).toEqual(['v2', 'legacy']);
    expect(data.debug).toBe(true);
    expect((data.extraction as Data).other).toBe(1);
  });

  it('rejects an unknown mode and leaves the row unchanged', async () => {
    let unchanged = false;
    let err: unknown;
    await rolledBack(async (tx) => {
      const prev = (await readRow(tx))?.data;
      err = await setExtractionMcpMode(tx, 'x' as never).catch((e) => e);
      unchanged = JSON.stringify((await readRow(tx))?.data) === JSON.stringify(prev);
    });
    expect(err).toBeInstanceOf(RangeError);
    expect(unchanged).toBe(true);
  });

  // #180: writers of different keys must not drop each other's update. Runs on the real, committed row (the
  // lost update only shows across separate connections); the setup restores the row before `afterAll` checks it.
  describe('concurrent writers', () => {
    it('both of two concurrent writes of different keys survive', async () => {
      const probe = `probe${process.pid}${Date.now()}`;
      const row = await readRow(db);
      const prior = (row?.data as Data | undefined)?.extraction;
      // A fresh database has no row yet; create it so the race is between two updates, not two inserts.
      if (!row) await setSettingsKey(db, 'extraction', {});
      try {
        for (let i = 0; i < 30; i++) {
          const mode = i % 2 ? 'v2' : 'legacy';
          await Promise.all([setExtractionMcpMode(db, mode), mergeSettingsKey(db, probe, { n: i })]);
          const data = ((await readRow(db))?.data as Data | undefined) ?? {};
          expect(await getExtractionMcpMode(db)).toBe(mode);
          expect(data[probe]).toEqual({ n: i });
        }
      } finally {
        // Put `extraction` back as it was and drop the probe key, each as one atomic statement, so the
        // whole-row check in afterAll still holds.
        if (prior === undefined)
          await db.execute(sql`update settings set data = data - 'extraction' where id = 1`);
        else await setSettingsKey(db, 'extraction', prior);
        await db.execute(sql`update settings set data = data - ${probe}::text where id = 1`);
        if (!row) await db.delete(settings).where(sql`${settings.id} = 1 and ${settings.data} = '{}'::jsonb`);
      }
    });
  });
});
