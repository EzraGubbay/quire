// @vitest-environment node
// Sign-in and session checks end to end against a real, migrated Postgres. Opt-in, and serial: it depends on
// whether any admin exists, and it writes the settings row. Every case runs in a transaction that starts from no
// accounts and is rolled back:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run serial-db --no-file-parallelism
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { verifySession } from '@/core/identity/login';
import { setSettingsKey } from '@/core/settings/store';
import { type Db, db, getSql } from '@/db/client';
import { userIdentities, users } from '@/db/schema';
import { accountClaims, admitSignIn, readSignupSetting, type SignInDeps } from './sign-in';
import { USER_CACHE_MS, userStore } from './users';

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

const deps = (tx: Db): SignInDeps => ({
  store: userStore(tx),
  signup: () => readSignupSetting(tx),
  allowSignup: async () => true,
});
const owner = { provider: 'github', accountId: '9000001', login: 'OWNER' } as const;
const second = { provider: 'github', accountId: '9000002', login: 'second' } as const;
const session = (uid: string, sv: number) => ({ user: { uid, sv, login: 'x' } });

afterAll(async () => {
  if (run) await getSql().end();
});

describe.skipIf(!run)('sign-in (real Postgres, serial)', () => {
  it('the owner signs in exactly as before: the configured login binds the bootstrap admin', () =>
    onEmptyAccounts(async (tx) => {
      await userStore(tx).ensureBootstrapAdmin('Owner');
      const first = await admitSignIn(owner, deps(tx));
      expect(first).toMatchObject({ ok: true, user: { role: 'admin' } });
      expect(await tx.select().from(userIdentities)).toMatchObject([
        { provider: 'github', providerAccountId: '9000001', login: 'OWNER' },
      ]);
      // The next sign-in is by account id: no second admin, no second identity.
      const again = await admitSignIn({ ...owner, login: 'renamed' }, deps(tx));
      expect(again.ok && first.ok && again.user.id === first.user.id).toBe(true);
      expect(await tx.select().from(users)).toHaveLength(1);
      expect(await accountClaims('github', '9000001', userStore(tx))).toMatchObject({ role: 'admin', sv: 0 });
    }));

  it('nobody else signs in, even with signup open, until the owner has', () =>
    onEmptyAccounts(async (tx) => {
      await userStore(tx).ensureBootstrapAdmin('Owner');
      await setSettingsKey(tx, 'signup', 'open');
      expect(await admitSignIn(second, deps(tx))).toEqual({ ok: false, reason: 'bootstrap-pending' });
      expect((await admitSignIn(owner, deps(tx))).ok).toBe(true);
      // Once bound, the owner's login is display only: another GitHub id with it gets its own plain account.
      expect(await admitSignIn({ ...owner, accountId: '9000003' }, deps(tx))).toMatchObject({
        ok: true,
        user: { role: 'user' },
      });
      expect(await tx.select().from(users).where(eq(users.role, 'admin'))).toHaveLength(1);
    }));

  it('a second GitHub account signs up when signup is open and is refused when it is paused', () =>
    onEmptyAccounts(async (tx) => {
      await userStore(tx).ensureBootstrapAdmin('Owner');
      await admitSignIn(owner, deps(tx));
      // No signup value at all is paused.
      expect(await readSignupSetting(tx)).toBe('paused');
      expect(await admitSignIn(second, deps(tx))).toEqual({ ok: false, reason: 'signup-paused' });
      await setSettingsKey(tx, 'signup', 'open');
      const created = await admitSignIn(second, deps(tx));
      expect(created).toMatchObject({ ok: true, user: { role: 'user', disabledAt: null } });
      await setSettingsKey(tx, 'signup', 'paused');
      // An existing account still signs in while signup is paused.
      expect(await admitSignIn(second, deps(tx))).toMatchObject({ ok: true, user: { role: 'user' } });
      expect(await admitSignIn({ ...second, accountId: '9000004' }, deps(tx))).toEqual({
        ok: false,
        reason: 'signup-paused',
      });
    }));

  it('a disabled user or a bumped session version is refused within the 30 s cache window', () =>
    onEmptyAccounts(async (tx) => {
      await userStore(tx).ensureBootstrapAdmin('Owner');
      await admitSignIn(owner, deps(tx));
      await setSettingsKey(tx, 'signup', 'open');
      const created = await admitSignIn(second, deps(tx));
      if (!created.ok) throw new Error('signup failed');
      const id = created.user.id;
      let time = 1_000_000;
      const store = userStore(tx, () => time);
      expect(await verifySession(session(id, 0), store.loadUser)).toMatchObject({ userId: id, role: 'user' });

      await tx.update(users).set({ sessionVersion: 1 }).where(eq(users.id, id));
      time += USER_CACHE_MS - 1;
      expect(await verifySession(session(id, 0), store.loadUser)).not.toBeNull(); // still cached
      time += 1;
      expect(await verifySession(session(id, 0), store.loadUser)).toBeNull();
      expect(await verifySession(session(id, 1), store.loadUser)).not.toBeNull();

      await tx.update(users).set({ disabledAt: new Date() }).where(eq(users.id, id));
      time += USER_CACHE_MS;
      expect(await verifySession(session(id, 1), store.loadUser)).toBeNull();
      expect(await admitSignIn(second, deps(tx))).toEqual({ ok: false, reason: 'disabled' });
      expect(await accountClaims('github', '9000002', userStore(tx))).toBeNull();
    }));

  it('a change made through the shared store applies at once after forget()', () =>
    onEmptyAccounts(async (tx) => {
      const [user] = await tx.insert(users).values({}).returning({ id: users.id });
      if (!user) throw new Error('no user');
      const store = userStore(tx, () => 0);
      expect(await verifySession(session(user.id, 0), store.loadUser)).not.toBeNull();
      await tx.update(users).set({ disabledAt: new Date() }).where(eq(users.id, user.id));
      store.forget(user.id);
      expect(await verifySession(session(user.id, 0), store.loadUser)).toBeNull();
    }));
});

describe.skipIf(!run)('local admin for auth off (real Postgres, serial)', () => {
  it('creates one admin with no sign-in identity, then reuses it', () =>
    onEmptyAccounts(async (tx) => {
      const store = userStore(tx);
      expect(await store.oldestAdmin()).toBeNull();
      const admin = await store.ensureLocalAdmin();
      expect(admin).toMatchObject({ role: 'admin', disabledAt: null });
      expect((await store.ensureLocalAdmin()).id).toBe(admin.id);
      expect(await tx.select().from(users)).toHaveLength(1);
      expect(await tx.select().from(userIdentities)).toEqual([]);
      expect((await store.oldestAdmin())?.id).toBe(admin.id);
    }));

  it('acts for the oldest existing admin, including a pending bootstrap admin', () =>
    onEmptyAccounts(async (tx) => {
      const store = userStore(tx);
      await store.ensureBootstrapAdmin('Owner');
      const [bootstrap] = await tx.select().from(users);
      await tx.insert(users).values({ role: 'admin', createdAt: new Date(Date.now() + 60_000) });
      expect((await store.ensureLocalAdmin()).id).toBe(bootstrap?.id);
      expect((await store.oldestAdmin())?.id).toBe(bootstrap?.id);
      expect(await tx.select().from(userIdentities)).toHaveLength(1);
    }));
});
