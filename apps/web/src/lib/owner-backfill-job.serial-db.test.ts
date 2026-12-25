// @vitest-environment node
// The owner backfill against a real, migrated Postgres. Opt-in, and serial: it updates every unowned row in the
// database. Every case runs in a transaction that starts from no accounts and is rolled back:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run serial-db --no-file-parallelism
import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { type Db, db, getSql } from '@/db/client';
import {
  aiUsage,
  clientLogs,
  lemidaCommands,
  macros,
  mobilePairingCodes,
  mobileTokens,
  mobileUploadJobs,
  projects,
  userIdentities,
  users,
} from '@/db/schema';
import { backfillOwner, unownedCounts } from './owner-backfill-job';
import { userStore } from './users';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;

const ROLLBACK = new Error('rollback');
async function onEmptyData(fn: (tx: Db) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      await tx.execute(sql`update projects set owner_user_id = null`);
      await tx.delete(users);
      for (const table of [aiUsage, clientLogs, lemidaCommands, macros, mobilePairingCodes, mobileTokens]) {
        await tx.delete(table);
      }
      await tx.delete(mobileUploadJobs);
      await tx.delete(projects);
      await fn(tx as unknown as Db);
      throw ROLLBACK;
    })
    .catch((err) => {
      if (err !== ROLLBACK) throw err;
    });
}

const NONE = {
  projects: 0,
  macros: 0,
  aiUsage: 0,
  clientLogs: 0,
  lemidaCommands: 0,
  mobileTokens: 0,
  mobilePairingCodes: 0,
  mobileUploadJobs: 0,
};

async function seed(tx: Db) {
  const rows = await tx
    .insert(projects)
    .values(
      Array.from({ length: 8 }, (_, i) => ({
        slug: `backfill-${randomUUID().slice(0, 8)}-${i}`,
        name: `Synthetic ${i}`,
        kind: i % 2 ? ('course' as const) : ('research' as const),
        updatedAt: new Date('2020-01-01T00:00:00Z'),
      })),
    )
    .returning();
  const courseId = rows.find((r) => r.kind === 'course')?.id ?? '';
  await tx.insert(macros).values({ name: 'R', definition: '\\mathbb{R}' });
  await tx.insert(aiUsage).values({ task: 'answer', model: 'synthetic' });
  await tx.insert(clientLogs).values({ session: 's', message: 'm', clientTs: new Date() });
  await tx.insert(lemidaCommands).values({ kind: 'sync' });
  await tx.insert(mobileTokens).values([
    { ownerLogin: 'OCTO', deviceName: 'mine', tokenHash: randomUUID() },
    { ownerLogin: 'stranger', deviceName: 'theirs', tokenHash: randomUUID() },
  ]);
  await tx
    .insert(mobilePairingCodes)
    .values({ codeHash: randomUUID(), ownerLogin: 'octo', expiresAt: new Date() });
  await tx.insert(mobileUploadJobs).values({ ownerLogin: 'Octo', courseId, idempotencyKey: 'k' });
}

const owners = async (tx: Db) =>
  (await tx.select({ owner: projects.ownerUserId }).from(projects).orderBy(projects.id)).map((r) => r.owner);

afterAll(async () => {
  if (run) await getSql().end();
});

describe.skipIf(!run)('owner backfill (real Postgres, serial)', () => {
  it('creates nothing on an empty database', () =>
    onEmptyData(async (tx) => {
      expect(await backfillOwner(tx)).toEqual(NONE);
      expect(await unownedCounts(tx)).toEqual(NONE);
      expect(await tx.select().from(users)).toEqual([]);
    }));

  it('does nothing while there is no admin', () =>
    onEmptyData(async (tx) => {
      await seed(tx);
      expect(await backfillOwner(tx)).toEqual(NONE);
      expect((await unownedCounts(tx)).projects).toBe(8);
    }));

  it('gives every unowned row to the admin, and a second run changes nothing', () =>
    onEmptyData(async (tx) => {
      await seed(tx);
      await userStore(tx).ensureBootstrapAdmin('octo');
      const [admin] = await tx.select().from(users);
      const moved = {
        projects: 8,
        macros: 1,
        aiUsage: 1,
        clientLogs: 1,
        lemidaCommands: 1,
        mobileTokens: 1,
        mobilePairingCodes: 1,
        mobileUploadJobs: 1,
      };
      expect(await unownedCounts(tx)).toEqual({ ...moved, mobileTokens: 2 });
      expect(await backfillOwner(tx)).toEqual(moved);
      expect(await owners(tx)).toEqual(Array(8).fill(admin?.id));
      const [touched] = await tx.select({ at: projects.updatedAt }).from(projects).limit(1);
      expect(touched?.at).toEqual(new Date('2020-01-01T00:00:00Z'));
      // A device paired under a login that is not the admin's stays unowned.
      expect(await unownedCounts(tx)).toEqual({ ...NONE, mobileTokens: 1 });
      expect(await backfillOwner(tx)).toEqual(NONE);
    }));

  it('never takes a row from its owner, and never maps a device to a non-admin', () =>
    onEmptyData(async (tx) => {
      const store = userStore(tx);
      await store.ensureBootstrapAdmin('octo');
      const other = await store.createUser({ provider: 'github', accountId: '9', login: 'stranger' });
      await seed(tx);
      const [mine] = await tx.select().from(projects).limit(1);
      await tx
        .update(projects)
        .set({ ownerUserId: other.id })
        .where(eq(projects.id, mine?.id ?? ''));
      await backfillOwner(tx);
      expect((await tx.select().from(projects).where(eq(projects.ownerUserId, other.id))).length).toBe(1);
      expect(
        await tx
          .select()
          .from(mobileTokens)
          .where(inArray(mobileTokens.userId, [other.id])),
      ).toEqual([]);
      expect(await tx.select().from(userIdentities)).toHaveLength(2);
    }));

  it('never maps a device whose login another account now carries (a reused login)', () =>
    onEmptyData(async (tx) => {
      const store = userStore(tx);
      await store.ensureBootstrapAdmin('octo');
      // The admin renamed on GitHub, but their identity still carries the old login; someone took that name.
      await store.createUser({ provider: 'github', accountId: '9', login: 'Octo' });
      await tx
        .insert(mobileTokens)
        .values({ ownerLogin: 'octo', deviceName: 'ambiguous', tokenHash: randomUUID() });
      expect((await backfillOwner(tx)).mobileTokens).toBe(0);
      expect((await unownedCounts(tx)).mobileTokens).toBe(1);
    }));

  it('leaves usage written with a provider unowned (a deleted account, not legacy spend)', () =>
    onEmptyData(async (tx) => {
      await userStore(tx).ensureBootstrapAdmin('octo');
      await tx.insert(aiUsage).values({ task: 'answer', model: 'synthetic', provider: 'openai' });
      expect((await backfillOwner(tx)).aiUsage).toBe(0);
      expect((await unownedCounts(tx)).aiUsage).toBe(0);
    }));
});
