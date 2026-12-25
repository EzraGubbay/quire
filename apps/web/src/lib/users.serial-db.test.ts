// @vitest-environment node
// The user store against a real, migrated Postgres. Opt-in, and serial: the bootstrap rules depend on whether
// any admin exists anywhere in the database. Every case but the two races runs in a transaction that starts from
// no accounts and is rolled back; the races commit and remove what they create:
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

  it('does not keep a cached row longer when the clock steps back', () =>
    onEmptyAccounts(async (tx) => {
      let time = 3_600_000;
      const store = userStore(tx, () => time);
      const user = await store.createUser({ provider: 'github', accountId: '8', login: 'eight' });
      await store.loadUser(user.id);
      await tx.update(users).set({ disabledAt: new Date() }).where(eq(users.id, user.id));
      time = 0;
      expect((await store.loadUser(user.id))?.disabledAt).not.toBeNull();
    }));
});

// These two commit, because a race needs two connections. Each removes what it created, so no admin is left
// behind for the other serial files (the project owner fallback expects none on CI).
describe.skipIf(!run)('user store races (real Postgres, serial, committed)', () => {
  it('two concurrent binds of the bootstrap identity: exactly one wins', async () => {
    const [admin] = await db.insert(users).values({ role: 'admin' }).returning();
    if (!admin) throw new Error('no admin row');
    try {
      const [identity] = await db
        .insert(userIdentities)
        .values({ userId: admin.id, provider: 'github', login: 'race' })
        .returning();
      if (!identity) throw new Error('no identity row');
      let release = () => {};
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked = () => {};
      const held = new Promise<void>((resolve) => {
        locked = resolve;
      });
      // The first bind holds its row lock until the gate opens.
      const first = db.transaction(async (tx) => {
        const won = await userStore(tx as unknown as Db).bindBootstrap(identity.id, {
          accountId: '1',
          login: 'race',
        });
        locked();
        await gate;
        return won;
      });
      await held;
      const second = userStore(db).bindBootstrap(identity.id, { accountId: '2', login: 'race' });
      // Wait until the second is blocked on that lock, so it re-checks the row after the first commits.
      for (let i = 0; i < 100; i++) {
        const waiting = await db.execute(
          sql`select 1 from pg_stat_activity where wait_event_type = 'Lock' and query ilike 'update "user_identities"%'`,
        );
        if (waiting.length > 0) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      release();
      expect(await first).toBe(true);
      expect(await second).toBe(false);
      const [row] = await db.select().from(userIdentities).where(eq(userIdentities.id, identity.id));
      expect(row?.providerAccountId).toBe('1');
    } finally {
      await db.delete(users).where(eq(users.id, admin.id));
    }
  });

  it('two concurrent boots create one bootstrap admin', async (ctx) => {
    const admins = await db.select().from(users).where(eq(users.role, 'admin'));
    // A local database may hold a bootstrapped admin; CI's fresh database must not.
    if (admins.length > 0 && !process.env.CI) ctx.skip();
    expect(admins).toEqual([]);
    try {
      const created = await Promise.all([
        userStore(db).ensureBootstrapAdmin('race'),
        userStore(db).ensureBootstrapAdmin('race'),
      ]);
      expect(created.filter(Boolean)).toHaveLength(1);
      expect(await db.select().from(users).where(eq(users.role, 'admin'))).toHaveLength(1);
    } finally {
      await db.delete(users).where(eq(users.role, 'admin'));
    }
  });
});
