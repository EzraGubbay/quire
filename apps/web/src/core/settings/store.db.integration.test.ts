// @vitest-environment node
// Atomic settings writes against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Settings row 1 is system-wide and shared with other test files running in parallel, so every case runs in a
// transaction that is rolled back: the row lock serializes against them and nothing leaks.
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { settings } from '@/db/schema';
import { mergeSettingsKey, type SettingsDb, setSettingsKey } from './store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;

type Data = Record<string, unknown>;
const readRow = async (d: SettingsDb) => (await d.select().from(settings).where(eq(settings.id, 1)))[0];
const readData = async (d: SettingsDb): Promise<Data> => ((await readRow(d))?.data as Data) ?? {};
const rolledBack = (fn: (tx: SettingsDb) => Promise<void>) =>
  expect(
    db.transaction(async (tx) => {
      await fn(tx);
      tx.rollback();
    }),
  ).rejects.toThrow();

describe.skipIf(!run)('settings store (integration)', () => {
  const before = run ? readRow(db) : Promise.resolve(undefined);
  afterAll(async () => {
    expect((await readRow(db))?.data).toEqual((await before)?.data);
    await getSql().end();
  });

  it('set inserts the row when it is missing', async () => {
    let data: Data = {};
    await rolledBack(async (tx) => {
      await tx.delete(settings).where(eq(settings.id, 1));
      await setSettingsKey(tx, 'debug', true);
      data = await readData(tx);
    });
    expect(data).toEqual({ debug: true });
  });

  it('set replaces only its key', async () => {
    let data: Data = {};
    await rolledBack(async (tx) => {
      await tx.delete(settings).where(eq(settings.id, 1));
      await tx.insert(settings).values({ id: 1, data: { theme: 'dark', jobs: { paused: true, x: 1 } } });
      await setSettingsKey(tx, 'jobs', { paused: false });
      data = await readData(tx);
    });
    expect(data).toEqual({ theme: 'dark', jobs: { paused: false } });
  });

  it('merge keeps sibling sub-keys and other keys', async () => {
    let data: Data = {};
    await rolledBack(async (tx) => {
      await tx.delete(settings).where(eq(settings.id, 1));
      await tx
        .insert(settings)
        .values({ id: 1, data: { theme: 'dark', extraction: { other: 1, mcp: 'legacy' } } });
      await mergeSettingsKey(tx, 'extraction', { mcp: 'v2' });
      data = await readData(tx);
    });
    expect(data).toEqual({ theme: 'dark', extraction: { other: 1, mcp: 'v2' } });
  });

  it('merge inserts the row when it is missing', async () => {
    let data: Data = {};
    await rolledBack(async (tx) => {
      await tx.delete(settings).where(eq(settings.id, 1));
      await mergeSettingsKey(tx, 'jobs', { paused: true });
      data = await readData(tx);
    });
    expect(data).toEqual({ jobs: { paused: true } });
  });

  it('merge over a non-object value starts from {}', async () => {
    let data: Data = {};
    await rolledBack(async (tx) => {
      await tx.delete(settings).where(eq(settings.id, 1));
      await tx.insert(settings).values({ id: 1, data: { jobs: 'oops', other: 1 } });
      await mergeSettingsKey(tx, 'jobs', { paused: true });
      data = await readData(tx);
    });
    expect(data).toEqual({ jobs: { paused: true }, other: 1 });
  });
});
