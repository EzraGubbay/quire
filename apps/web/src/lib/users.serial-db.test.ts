// @vitest-environment node
// The user store against a real, migrated Postgres. Opt-in, and serial: the bootstrap rules depend on whether
// any admin exists anywhere in the database. Every case runs in a transaction that starts from no accounts and
// is rolled back, so nothing is committed:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run serial-db --no-file-parallelism
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { decideSignIn } from '@/core/identity/users';
import { type Db, db, getSql } from '@/db/client';
import { userIdentities, users } from '@/db/schema';
import { userStore } from './users';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;

const ROLLBACK = new Error('rollback');
async function onEmptyAccounts(fn: (tx: Db) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      await tx.execute(sql`update projects set owner_user_id = null`);
      await tx.delete(users);
      await fn(tx as unknown as Db);
      throw ROLLBACK;
    })
    .catch((err) => {
      if (err !== ROLLBACK) throw err;
    });
}

const identities = (tx: Db) => tx.select().from(userIdentities).orderBy(userIdentities.id);
const allUsers = (tx: Db) => tx.select().from(users).orderBy(users.id);
const pending = async (tx: Db) => {
  const state = await userStore(tx).bootstrap();
  if (state.state !== 'pending') throw new Error(`expected pending, got ${state.state}`);
  return state;
};

afterAll(async () => {
  if (run) await getSql().end();
});

describe.skipIf(!run)('user store (real Postgres, serial)', () => {
  it('creates the pending bootstrap admin once', () =>
    onEmptyAccounts(async (tx) => {
      const store = userStore(tx);
      expect(await store.bootstrap()).toEqual({ state: 'missing' });
      expect(await store.ensureBootstrapAdmin('Octo')).toBe(true);
      expect(await store.ensureBootstrapAdmin('Octo')).toBe(false);
      expect(await allUsers(tx)).toHaveLength(1);
      expect(await identities(tx)).toMatchObject([
        { provider: 'github', providerAccountId: null, login: 'Octo' },
      ]);
      expect(await pending(tx)).toMatchObject({ login: 'Octo', user: { role: 'admin' } });
    }));

  it('creates nothing without a configured login', () =>
    onEmptyAccounts(async (tx) => {
      expect(await userStore(tx).ensureBootstrapAdmin('')).toBe(false);
      expect(await allUsers(tx)).toEqual([]);
    }));

  it('creates no bootstrap admin while any admin exists, whatever its login or state', () =>
    onEmptyAccounts(async (tx) => {
      await tx.insert(users).values({ role: 'admin', disabledAt: new Date() });
      expect(await userStore(tx).ensureBootstrapAdmin('someone-else')).toBe(false);
      expect(await allUsers(tx)).toHaveLength(1);
      expect(await identities(tx)).toEqual([]);
      // No admin has signed in through an identity, so signup stays closed.
      expect(await userStore(tx).bootstrap()).toEqual({ state: 'missing' });
    }));

  it('an unbound identity of a non-admin is not a pending bootstrap', () =>
    onEmptyAccounts(async (tx) => {
      const [u] = await tx.insert(users).values({ role: 'user' }).returning();
      await tx.insert(userIdentities).values({ userId: u?.id ?? '', provider: 'github', login: 'Octo' });
      expect(await userStore(tx).bootstrap()).toEqual({ state: 'missing' });
    }));

  it('maps a null login to an empty string, which admits nobody', () =>
    onEmptyAccounts(async (tx) => {
      const [u] = await tx.insert(users).values({ role: 'admin' }).returning();
      await tx.insert(userIdentities).values({ userId: u?.id ?? '', provider: 'github' });
      expect((await pending(tx)).login).toBe('');
      const store = userStore(tx);
      const decision = await decideSignIn(
        { provider: 'github', accountId: '1', login: process.env.ALLOWED_GITHUB_LOGIN ?? 'anyone' },
        { ...store, signup: async () => 'open', allowSignup: async () => true },
      );
      expect(decision).toEqual({ ok: false, reason: 'bootstrap-pending' });
    }));

  it('binds the bootstrap identity only while it is unbound', () =>
    onEmptyAccounts(async (tx) => {
      const store = userStore(tx);
      await store.ensureBootstrapAdmin('octo');
      const { identityId, user } = await pending(tx);
      expect(await store.bindBootstrap(identityId, { accountId: '', login: 'octo' })).toBe(false);
      expect(await store.bindBootstrap(identityId, { accountId: '42', login: 'Octo' })).toBe(true);
      expect(await store.bindBootstrap(identityId, { accountId: '43', login: 'octo' })).toBe(false);
      expect(await identities(tx)).toMatchObject([{ providerAccountId: '42', login: 'Octo' }]);
      expect(await store.bootstrap()).toEqual({ state: 'bound' });
      expect(await store.findUserByIdentity('github', '42')).toEqual(user);
      expect(await store.findUserByIdentity('github', '43')).toBeNull();
      expect(await store.findUserByIdentity('google', '42')).toBeNull();
    }));

  it('creates a user with its identity, and returns the same account the second time', () =>
    onEmptyAccounts(async (tx) => {
      const store = userStore(tx);
      const profile = { provider: 'google', accountId: 'sub-1', login: '', email: 'a@example.test' } as const;
      const first = await store.createUser(profile);
      expect(first).toMatchObject({ role: 'user', sessionVersion: 0, disabledAt: null });
      expect(await store.createUser(profile)).toEqual(first);
      expect(await allUsers(tx)).toHaveLength(1);
      expect(await identities(tx)).toMatchObject([
        { userId: first.id, providerAccountId: 'sub-1', login: null, email: 'a@example.test' },
      ]);
    }));

  it('never creates an identity without an account id', () =>
    onEmptyAccounts(async (tx) => {
      await expect(
        userStore(tx).createUser({ provider: 'github', accountId: '', login: 'x' }),
      ).rejects.toThrow(/account id/);
      expect(await allUsers(tx)).toEqual([]);
    }));

  it('caches a loaded row for 30 seconds', () =>
    onEmptyAccounts(async (tx) => {
      let time = 0;
      const store = userStore(tx, () => time);
      const user = await store.createUser({ provider: 'github', accountId: '7', login: 'seven' });
      expect(await store.loadUser(user.id)).toEqual(user);
      await tx.update(users).set({ sessionVersion: 1 }).where(eq(users.id, user.id));
      time = 29_999;
      expect((await store.loadUser(user.id))?.sessionVersion).toBe(0);
      time = 30_000;
      expect((await store.loadUser(user.id))?.sessionVersion).toBe(1);
      await tx.update(users).set({ sessionVersion: 2 }).where(eq(users.id, user.id));
      store.forget(user.id);
      expect((await store.loadUser(user.id))?.sessionVersion).toBe(2);
      expect(await store.loadUser('not-a-uuid')).toBeNull();
    }));
});
