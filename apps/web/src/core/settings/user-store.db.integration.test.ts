// @vitest-environment node
// Per-user settings against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every case creates its own users, so rows may be committed (concurrency needs real transactions) without
// touching anything another test file reads. Deleting the users removes their settings rows.
import { randomUUID } from 'node:crypto';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import type { Viewer } from '@/core/identity/viewer';
import { db, getSql } from '@/db/client';
import { userSettings, users } from '@/db/schema';
import { getUserSettings, mergeUserSettingsKey, setUserLimits, setUserSettingsKey } from './user-store';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;

const DEFAULTS = { theme: 'system', ai: null, lemida: {}, notifications: {}, limits: {} };

describe.skipIf(!run)('user settings store (integration)', () => {
  const created: string[] = [];
  const newUser = async (): Promise<string> => {
    const [u] = await db
      .insert(users)
      .values({ displayName: `it-${randomUUID()}` })
      .returning({ id: users.id });
    if (!u) throw new Error('no user');
    created.push(u.id);
    return u.id;
  };
  const rows = (ids: string[]) =>
    db.select().from(userSettings).where(inArray(userSettings.userId, ids)).orderBy(asc(userSettings.userId));

  afterAll(async () => {
    if (created.length) await db.delete(users).where(inArray(users.id, created));
    await getSql().end();
  });

  it('returns the defaults, and creates no row, for a user without one', async () => {
    const a = await newUser();
    expect(await getUserSettings(a)).toEqual(DEFAULTS);
    expect(await rows([a])).toEqual([]);
  });

  it('never mixes two users', async () => {
    const a = await newUser();
    const b = await newUser();
    await setUserSettingsKey(db, a, 'theme', 'dark');
    await mergeUserSettingsKey(db, a, 'ai', { budget: { monthlyUsd: 5 } });
    expect(await getUserSettings(b)).toEqual(DEFAULTS);

    await setUserSettingsKey(db, b, 'theme', 'light');
    await mergeUserSettingsKey(db, b, 'ai', { providerBlocked: null });

    expect(await getUserSettings(a)).toEqual({
      ...DEFAULTS,
      theme: 'dark',
      ai: { budget: { monthlyUsd: 5 } },
    });
    expect(await getUserSettings(b)).toEqual({ ...DEFAULTS, theme: 'light', ai: { providerBlocked: null } });

    // More writes for A leave B's row byte-identical, timestamp included.
    const raw = (id: string) => db.select().from(userSettings).where(eq(userSettings.userId, id));
    const before = await raw(b);
    await setUserSettingsKey(db, a, 'theme', 'system');
    await mergeUserSettingsKey(db, a, 'ai', { providerBlocked: 'x' });
    expect(await raw(b)).toEqual(before);
  });

  it('writes limits only through setUserLimits, and only for an admin', async () => {
    const a = await newUser();
    const asA: Viewer = { userId: a, role: 'user', via: 'session' };
    const admin: Viewer = { userId: randomUUID(), role: 'admin', via: 'session' };
    await expect(setUserSettingsKey(db, a, 'limits' as never, { storageBytes: 1 })).rejects.toThrow(
      RangeError,
    );
    await expect(mergeUserSettingsKey(db, a, 'limits' as never, { storageBytes: 1 })).rejects.toThrow(
      RangeError,
    );
    await expect(setUserLimits(db, asA, a, { storageBytes: 1 })).rejects.toThrow('only an admin');
    expect(await rows([a])).toEqual([]);

    await setUserSettingsKey(db, a, 'theme', 'dark');
    await setUserLimits(db, admin, a, { storageBytes: 5, queuedJobs: 2 });
    await setUserLimits(db, admin, a, { storageBytes: 7 });
    expect(await getUserSettings(a)).toEqual({ ...DEFAULTS, theme: 'dark', limits: { storageBytes: 7 } });
  });

  it('set replaces only its key; merge keeps sibling sub-keys and replaces non-objects', async () => {
    const a = await newUser();
    await setUserSettingsKey(db, a, 'lemida', { sessionStatus: 'valid', lastSyncSummary: 'x' });
    await setUserSettingsKey(db, a, 'notifications', 'junk');
    await mergeUserSettingsKey(db, a, 'lemida', { lastSyncSummary: 'y' });
    await mergeUserSettingsKey(db, a, 'notifications', { push: false });
    await setUserSettingsKey(db, a, 'theme', 'dark');
    await setUserSettingsKey(db, a, 'theme', 'light');

    expect(await getUserSettings(a)).toEqual({
      ...DEFAULTS,
      theme: 'light',
      lemida: { sessionStatus: 'valid', lastSyncSummary: 'y' },
      notifications: { push: false },
    });
  });

  it('a second writer waits for the first and keeps its keys', async () => {
    const a = await newUser();
    await setUserSettingsKey(db, a, 'ai', { kept: 1 });
    let second: Promise<void> | undefined;
    await db.transaction(async (tx) => {
      await mergeUserSettingsKey(tx, a, 'ai', { first: 1 });
      // Another connection: blocks on the row until this transaction commits.
      second = mergeUserSettingsKey(db, a, 'ai', { second: 1 });
      await new Promise((r) => setTimeout(r, 100));
    });
    await second;
    expect((await getUserSettings(a)).ai).toEqual({ kept: 1, first: 1, second: 1 });
  });

  it('concurrent writes for the same user lose nothing, even when the row does not exist yet', async () => {
    const a = await newUser();
    const n = Array.from({ length: 20 }, (_, i) => i);
    await Promise.all([
      ...n.map((i) => mergeUserSettingsKey(db, a, 'ai', { [`k${i}`]: i })),
      mergeUserSettingsKey(db, a, 'lemida', { agentSeenAt: 'now' }),
      setUserSettingsKey(db, a, 'theme', 'dark'),
    ]);
    expect(await getUserSettings(a)).toEqual({
      ...DEFAULTS,
      theme: 'dark',
      ai: Object.fromEntries(n.map((i) => [`k${i}`, i])),
      lemida: { agentSeenAt: 'now' },
    });
  });

  it('a value of the wrong shape falls back to the default for that key only', async () => {
    const a = await newUser();
    await db.insert(userSettings).values({
      userId: a,
      data: { theme: 'neon', ai: [1], lemida: { a: 1 }, notifications: null, unknown: true },
    });
    expect(await getUserSettings(a)).toEqual({ ...DEFAULTS, lemida: { a: 1 } });
  });

  it('refuses an unknown key and an undefined value without writing', async () => {
    const a = await newUser();
    await expect(setUserSettingsKey(db, a, 'jobs' as never, {})).rejects.toThrow(RangeError);
    await expect(mergeUserSettingsKey(db, a, 'jobs' as never, {})).rejects.toThrow(RangeError);
    await expect(setUserSettingsKey(db, a, 'theme', undefined)).rejects.toThrow(RangeError);
    expect(await rows([a])).toEqual([]);
  });
});
