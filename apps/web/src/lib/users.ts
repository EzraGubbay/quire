// Accounts and their sign-in identities: the database side of the sign-in rules in core/identity/users.ts.
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { BootstrapState, SignInProfile, SignInProvider, UserRow } from '@/core/identity/users';
import { type Db, db as defaultDb } from '@/db/client';
import { userIdentities, users } from '@/db/schema';

/** How long a loaded row is trusted, and so how late a revoked session can still be admitted. */
export const USER_CACHE_MS = 30_000;
const USER_CACHE_MAX = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type NewAccount = SignInProfile &
  Readonly<{ email?: string | null; displayName?: string | null; avatarUrl?: string | null }>;

const userRow = {
  id: users.id,
  role: users.role,
  sessionVersion: users.sessionVersion,
  disabledAt: users.disabledAt,
};

class IdentityTaken extends Error {}

export function userStore(db: Db = defaultDb, now: () => number = Date.now) {
  const cache = new Map<string, { row: UserRow | null; at: number }>();

  async function findUserByIdentity(provider: SignInProvider, accountId: string): Promise<UserRow | null> {
    if (!accountId) return null;
    const [row] = await db
      .select(userRow)
      .from(userIdentities)
      .innerJoin(users, eq(users.id, userIdentities.userId))
      .where(and(eq(userIdentities.provider, provider), eq(userIdentities.providerAccountId, accountId)));
    return row ?? null;
  }

  return {
    findUserByIdentity,

    /**
     * Where the first admin stands: pending while an admin's GitHub identity has no account id, bound once an
     * admin has an identity with one, and missing otherwise (which keeps signup closed).
     */
    async bootstrap(): Promise<BootstrapState> {
      const [pending] = await db
        .select({ ...userRow, identityId: userIdentities.id, login: userIdentities.login })
        .from(userIdentities)
        .innerJoin(users, eq(users.id, userIdentities.userId))
        .where(
          and(
            eq(users.role, 'admin'),
            eq(userIdentities.provider, 'github'),
            isNull(userIdentities.providerAccountId),
          ),
        );
      if (pending) {
        const { identityId, login, ...user } = pending;
        // Never undefined: the sign-in rule would fall back to the environment's login.
        return { state: 'pending', identityId, login: login ?? '', user };
      }
      const [bound] = await db
        .select({ id: users.id })
        .from(userIdentities)
        .innerJoin(users, eq(users.id, userIdentities.userId))
        .where(and(eq(users.role, 'admin'), isNotNull(userIdentities.providerAccountId)))
        .limit(1);
      return bound ? { state: 'bound' } : { state: 'missing' };
    },

    /** Creates the first admin, waiting for `login` to sign in. A no-op once any admin exists. */
    async ensureBootstrapAdmin(login: string): Promise<boolean> {
      if (!login) return false;
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('quire.bootstrap-admin'))`);
        const [admin] = await tx.select({ id: users.id }).from(users).where(eq(users.role, 'admin')).limit(1);
        if (admin) return false;
        const [user] = await tx.insert(users).values({ role: 'admin' }).returning({ id: users.id });
        if (!user) throw new Error('bootstrap admin insert returned no row');
        await tx.insert(userIdentities).values({ userId: user.id, provider: 'github', login });
        return true;
      });
    },

    /**
     * Stores the account id on the bootstrap identity. False when it is already bound (another sign-in won
     * the race): the caller must then refuse.
     */
    async bindBootstrap(
      identityId: string,
      profile: Readonly<{ accountId: string; login: string; email?: string | null }>,
    ): Promise<boolean> {
      if (!profile.accountId) return false;
      const bound = await db
        .update(userIdentities)
        .set({
          providerAccountId: profile.accountId,
          login: profile.login || null,
          email: profile.email ?? null,
          lastLoginAt: new Date(),
        })
        .where(and(eq(userIdentities.id, identityId), isNull(userIdentities.providerAccountId)))
        .returning({ id: userIdentities.id });
      return bound.length > 0;
    },

    /** The oldest admin (the one the master key and the owner backfill act for), or null when there is none. */
    async oldestAdmin(): Promise<UserRow | null> {
      const [admin] = await db
        .select(userRow)
        .from(users)
        .where(eq(users.role, 'admin'))
        .orderBy(asc(users.createdAt), asc(users.id))
        .limit(1);
      return admin ?? null;
    },

    /**
     * The admin that requests act for when auth is off (never in production): the oldest admin, or a new one
     * with no sign-in identity when there is none. Never a GitHub identity, which could later be bound by
     * whoever signs in with a matching login.
     */
    async ensureLocalAdmin(): Promise<UserRow> {
      return db.transaction(async (tx) => {
        // The bootstrap lock, so this and ensureBootstrapAdmin never both create an admin.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('quire.bootstrap-admin'))`);
        const [admin] = await tx
          .select(userRow)
          .from(users)
          .where(eq(users.role, 'admin'))
          .orderBy(asc(users.createdAt), asc(users.id))
          .limit(1);
        if (admin) return admin;
        const [created] = await tx.insert(users).values({ role: 'admin' }).returning(userRow);
        if (!created) throw new Error('local admin insert returned no row');
        return created;
      });
    },

    /** A new account with role 'user'. If the identity already exists, returns its account instead. */
    async createUser(profile: NewAccount): Promise<UserRow> {
      if (!profile.accountId) throw new Error('createUser: an account id is required');
      try {
        return await db.transaction(async (tx) => {
          const [user] = await tx
            .insert(users)
            .values({
              displayName: profile.displayName ?? null,
              email: profile.email ?? null,
              avatarUrl: profile.avatarUrl ?? null,
            })
            .returning(userRow);
          if (!user) throw new Error('user insert returned no row');
          const identity = await tx
            .insert(userIdentities)
            .values({
              userId: user.id,
              provider: profile.provider,
              providerAccountId: profile.accountId,
              login: profile.login || null,
              email: profile.email ?? null,
              lastLoginAt: new Date(),
            })
            .onConflictDoNothing({ target: [userIdentities.provider, userIdentities.providerAccountId] })
            .returning({ id: userIdentities.id });
          if (identity.length === 0) throw new IdentityTaken();
          return user;
        });
      } catch (err) {
        if (!(err instanceof IdentityTaken)) throw err;
        const existing = await findUserByIdentity(profile.provider, profile.accountId);
        if (!existing) throw new Error('createUser: identity is taken but has no account');
        return existing;
      }
    },

    /** The row behind a session, at most USER_CACHE_MS old. */
    async loadUser(id: string): Promise<UserRow | null> {
      if (!UUID.test(id)) return null;
      const time = now();
      const hit = cache.get(id);
      // A clock stepped back must not stretch a hit's life: a hit from the "future" is stale.
      if (hit && hit.at <= time && time - hit.at < USER_CACHE_MS) return hit.row;
      const [found] = await db.select(userRow).from(users).where(eq(users.id, id));
      const row = found ?? null;
      if (cache.size >= USER_CACHE_MAX) cache.clear();
      cache.set(id, { row, at: time });
      return row;
    },

    /** Drops a cached row, so a change made by this process applies at once. */
    forget(id: string): void {
      cache.delete(id);
    },
  };
}

export type UserStore = ReturnType<typeof userStore>;

let shared: UserStore | undefined;

/**
 * The process's one store. Request code must use it: its row cache is what forget() clears, so a change this
 * process makes (disable, sign out everywhere) applies at once instead of after the cache window.
 */
export function sharedUserStore(): UserStore {
  shared ??= userStore();
  return shared;
}
