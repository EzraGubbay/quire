// @vitest-environment node
// extraction.mcp setting against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Settings row 1 is shared with other test files running in parallel, so every case runs inside a transaction
// that is rolled back: the row lock serializes against them and nothing leaks. Never commit to the settings row
// here (the whole-row check below would race); committed cases belong in core/settings/settings.serial-db.test.ts.
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { settings } from '@/db/schema';
import { getExtractionMcpMode, getExtractionMcpState, setExtractionMcpMode } from './settings';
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
      await setExtractionMcpMode(tx, 'v2', { by: 'user-a' });
      seen.push(await getExtractionMcpMode(tx));
      data = ((await readRow(tx))?.data as Data) ?? {};
      await setExtractionMcpMode(tx, 'legacy', { by: 'user-a' });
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
      err = await setExtractionMcpMode(tx, 'x' as never, { by: 'user-a' }).catch((e) => e);
      unchanged = JSON.stringify((await readRow(tx))?.data) === JSON.stringify(prev);
    });
    expect(err).toBeInstanceOf(RangeError);
    expect(unchanged).toBe(true);
  });

  it('records who changed the mode and when', async () => {
    let state: Awaited<ReturnType<typeof getExtractionMcpState>> | undefined;
    await rolledBack(async (tx) => {
      await setExtractionMcpMode(tx, 'v2', { by: 'user-a', at: new Date('2026-11-28T10:00:00Z') });
      state = await getExtractionMcpState(tx);
    });
    expect(state).toEqual({ mode: 'v2', changedBy: 'user-a', changedAt: '2026-11-28T10:00:00.000Z' });
  });
});
