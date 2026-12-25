// @vitest-environment node
// Rehearsal of the owner's first sign-in after the accounts deploy, through the real Auth.js callbacks in auth.ts
// and the real user store against a migrated Postgres. Opt-in and serial (it depends on whether any admin exists);
// every case runs in a transaction that starts from no accounts and is rolled back:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run serial-db --no-file-parallelism
import { sql } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { sessionClaims, verifySession } from '@/core/identity/login';
import { type Db, db, getSql } from '@/db/client';
import { userIdentities, users } from '@/db/schema';
import type { UserStore } from '@/lib/users';

type Callbacks = {
  signIn: (a: unknown) => Promise<boolean>;
  jwt: (a: unknown) => Promise<Record<string, unknown> | null>;
  session: (a: unknown) => { user: Record<string, unknown> };
};
const h = vi.hoisted(() => ({
  config: undefined as undefined | { callbacks: Callbacks },
  store: undefined as unknown,
}));
vi.mock('next-auth', () => ({
  default: (config: typeof h.config) => {
    h.config = config;
    return { handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
  },
}));
vi.mock('next-auth/providers/github', () => ({ default: {} }));
// The callbacks use the process's shared store; here it is a store on the test's rolled-back transaction.
vi.mock('@/lib/users', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/users')>()),
  sharedUserStore: () => h.store,
}));

const { userStore } = await import('@/lib/users');

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;

const ROLLBACK = new Error('rollback');
async function onEmptyAccounts(fn: (tx: Db, store: UserStore) => Promise<void>): Promise<void> {
  await db
    .transaction(async (tx) => {
      await tx.execute(sql`update projects set owner_user_id = null`);
      await tx.delete(users);
      const store = userStore(tx as unknown as Db);
      h.store = store;
      await fn(tx as unknown as Db, store);
      throw ROLLBACK;
    })
    .catch((err) => {
      if (err !== ROLLBACK) throw err;
    });
}

async function callbacks(): Promise<Callbacks> {
  await import('./auth');
  if (!h.config) throw new Error('config not captured');
  return h.config.callbacks;
}

const GITHUB = { provider: 'github', type: 'oauth', providerAccountId: '583231' };
// GitHub sends the numeric id as a number; the configured login may differ in case.
const OWNER_PROFILE = { id: 583231, login: 'owner', email: null, name: 'Owner', avatar_url: null };

/** One full sign-in as Auth.js runs it: signIn, then jwt with the account, then session. */
async function signInAs(cb: Callbacks, profile: Record<string, unknown>) {
  if (!(await cb.signIn({ account: GITHUB, profile }))) return null;
  const token = await cb.jwt({ token: { sub: 'x' }, account: GITHUB, profile });
  if (!token) return null;
  return cb.session({ session: { user: {}, expires: '2099-01-01T00:00:00.000Z' }, token });
}

afterAll(async () => {
  if (run) await getSql().end();
});

describe.skipIf(!run)("owner's first sign-in after deploy (real callbacks, real Postgres, serial)", () => {
  it('legacy cookie -> signed out; GitHub sign-in binds the bootstrap admin; the next sign-in finds it by id', () =>
    onEmptyAccounts(async (tx, store) => {
      // MU6 state on deploy: the bootstrap admin with a pending GitHub identity (login, no account id).
      expect(await store.ensureBootstrapAdmin('Owner')).toBe(true);
      const [admin] = await tx.select().from(users);
      if (!admin) throw new Error('no bootstrap admin');
      const cb = await callbacks();

      // 1. The cookie from before accounts: Auth.js drops it (null token clears the cookie), and the proxy's
      // claim gate sees no account, so a page redirects to sign-in. Its login is never looked up.
      expect(await cb.jwt({ token: { login: 'Owner', sub: '1' } })).toBeNull();
      expect(sessionClaims({ user: { login: 'Owner' }, expires: '2099-01-01T00:00:00.000Z' })).toBeNull();
      expect(await tx.select().from(userIdentities)).toMatchObject([{ providerAccountId: null }]);

      // 2. First GitHub sign-in: binds the pending identity to the numeric id, issues the admin's claims.
      const first = await signInAs(cb, OWNER_PROFILE);
      expect(first?.user).toMatchObject({ uid: admin.id, role: 'admin', sv: 0, login: 'owner' });
      expect(await tx.select().from(userIdentities)).toMatchObject([
        { userId: admin.id, provider: 'github', providerAccountId: '583231' },
      ]);
      expect(await verifySession(first, store.loadUser)).toEqual({
        userId: admin.id,
        role: 'admin',
        login: 'owner',
      });

      // 3. Second sign-in (login renamed on GitHub): found by account id, same account, nothing new written.
      const second = await signInAs(cb, { ...OWNER_PROFILE, login: 'renamed' });
      expect(second?.user).toMatchObject({ uid: admin.id, role: 'admin' });
      expect(await tx.select().from(users)).toHaveLength(1);
      expect(await tx.select().from(userIdentities)).toHaveLength(1);

      // 4. Signup is paused by default: another GitHub account is refused and gets no token.
      expect(await signInAs(cb, { id: 777, login: 'someone' })).toBeNull();
      expect(await tx.select().from(users)).toHaveLength(1);
    }));

  it('before the owner binds, another GitHub account with a different login is refused', () =>
    onEmptyAccounts(async (tx, store) => {
      await store.ensureBootstrapAdmin('Owner');
      const cb = await callbacks();
      expect(await signInAs(cb, { id: 777, login: 'someone' })).toBeNull();
      expect(await tx.select().from(userIdentities)).toMatchObject([{ providerAccountId: null }]);
    }));
});
