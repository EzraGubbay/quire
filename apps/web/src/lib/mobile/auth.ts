// Per-device token auth for /api/mobile/v1. Raw tokens and pairing codes are never stored: only their
// SHA-256 hashes. A device belongs to the account (`userId`) bound to the code at mint time and carried on the
// token; that account is checked on every request. `ownerLogin` is for display (`GET /me`).
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { checkSessionClaims, type UserRow } from '@/core/identity/users';
import { db } from '@/db/client';
import { mobilePairingCodes, mobilePushRegistrations, mobileTokens, users } from '@/db/schema';

export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
// Unambiguous (no 0/O/1/I/L) so it is easy to type from a screen; a subset of [0-9A-Za-z].
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export interface TokenRow {
  id: string;
  ownerLogin: string;
  userId: string | null;
  deviceName: string;
  tokenHash: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** The account a device is paired to. */
export interface DeviceOwner {
  userId: string;
  login: string;
}

export type DeviceUser = UserRow & Readonly<{ displayName: string | null }>;

export interface Principal {
  login: string;
  userId: string;
  displayName: string | null;
  tokenId: string;
  deviceName: string;
  createdAt: Date;
}

/** Persistence seam; the SQL implementation is `dbStore`, tests use an in-memory one. */
export interface AuthStore {
  insertCode(codeHash: string, ownerLogin: string, userId: string, expiresAt: Date): Promise<void>;
  /** Atomically mark an unused, unexpired code used and return its owner; null if none. */
  consumeCode(codeHash: string, now: Date): Promise<{ ownerLogin: string; userId: string | null } | null>;
  insertToken(row: {
    ownerLogin: string;
    userId: string;
    deviceName: string;
    tokenHash: string;
  }): Promise<TokenRow>;
  /** Read on every request (no cache), so disabling an account applies at once. */
  loadUser(id: string): Promise<DeviceUser | null>;
  findActiveByHash(tokenHash: string): Promise<TokenRow | null>;
  touch(id: string, now: Date): Promise<void>;
  revoke(id: string, now: Date): Promise<void>;
}

export const hashSecret = (s: string): string => createHash('sha256').update(s).digest('hex');

const normalizeCode = (code: string) => code.trim().toUpperCase();

export const dbStore: AuthStore = {
  async insertCode(codeHash, ownerLogin, userId, expiresAt) {
    await db.insert(mobilePairingCodes).values({ codeHash, ownerLogin, userId, expiresAt });
  },
  async loadUser(id) {
    const [user] = await db
      .select({
        id: users.id,
        role: users.role,
        sessionVersion: users.sessionVersion,
        disabledAt: users.disabledAt,
        displayName: users.displayName,
      })
      .from(users)
      .where(eq(users.id, id));
    return user ?? null;
  },
  async consumeCode(codeHash, now) {
    // Single statement: concurrent exchanges of one code can win at most once.
    const [row] = await db
      .update(mobilePairingCodes)
      .set({ usedAt: now })
      .where(
        and(
          eq(mobilePairingCodes.codeHash, codeHash),
          isNull(mobilePairingCodes.usedAt),
          gt(mobilePairingCodes.expiresAt, now),
        ),
      )
      .returning({ ownerLogin: mobilePairingCodes.ownerLogin, userId: mobilePairingCodes.userId });
    return row ?? null;
  },
  async insertToken(row) {
    const [t] = await db.insert(mobileTokens).values(row).returning();
    if (!t) throw new Error('mobile token insert returned no row');
    return t;
  },
  async findActiveByHash(tokenHash) {
    const [t] = await db
      .select()
      .from(mobileTokens)
      .where(and(eq(mobileTokens.tokenHash, tokenHash), isNull(mobileTokens.revokedAt)))
      .limit(1);
    return t ?? null;
  },
  async touch(id, now) {
    await db.update(mobileTokens).set({ lastUsedAt: now }).where(eq(mobileTokens.id, id));
  },
  async revoke(id, now) {
    // Revocation is a soft update, so the FK cascade never fires: delete the device's push registration in the
    // same transaction (its pending outbox rows cascade). Covers DELETE /auth/token and web Settings → Revoke.
    await db.transaction(async (tx) => {
      await tx
        .update(mobileTokens)
        .set({ revokedAt: now })
        .where(and(eq(mobileTokens.id, id), isNull(mobileTokens.revokedAt)));
      await tx.delete(mobilePushRegistrations).where(eq(mobilePushRegistrations.tokenId, id));
    });
  },
};

// A device token remembers the account's session version at pairing as a `.<n>` suffix (none for 0, so tokens
// issued before accounts stay valid). The stored hash covers the suffix, so it cannot be edited. Bumping the
// account's version ("sign out everywhere") therefore refuses every device paired before it.
const tokenVersion = (token: string) => Number(/\.(\d+)$/.exec(token)?.[1] ?? 0);

/** The account behind a device row, or null when it may not act: no account, missing, disabled or signed out. */
async function liveUser(userId: string | null, sv: number | null, store: AuthStore) {
  if (!userId) return null;
  const user = await store.loadUser(userId);
  if (!user) return null;
  return checkSessionClaims({ uid: userId, sv: sv ?? user.sessionVersion }, user).ok ? user : null;
}

export async function createPairingCode(
  owner: DeviceOwner,
  store: AuthStore = dbStore,
  now: Date = new Date(),
): Promise<{ code: string; expiresAt: Date }> {
  const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  const expiresAt = new Date(now.getTime() + PAIRING_CODE_TTL_MS);
  await store.insertCode(hashSecret(code), owner.login, owner.userId, expiresAt);
  return { code, expiresAt };
}

/** Exchange a code for a device token (returned raw, exactly once). Null if invalid, used or expired. */
export async function exchangePairingCode(
  code: string,
  deviceName: string,
  store: AuthStore = dbStore,
  now: Date = new Date(),
): Promise<{ token: string; device: { id: string; name: string; createdAt: string } } | null> {
  const owner = await store.consumeCode(hashSecret(normalizeCode(code)), now);
  if (!owner) return null;
  const user = await liveUser(owner.userId, null, store);
  if (!user) return null;
  const secret = randomBytes(32).toString('base64url');
  const token = user.sessionVersion ? `${secret}.${user.sessionVersion}` : secret;
  const row = await store.insertToken({
    ownerLogin: owner.ownerLogin,
    userId: user.id,
    deviceName,
    tokenHash: hashSecret(token),
  });
  return { token, device: { id: row.id, name: row.deviceName, createdAt: row.createdAt.toISOString() } };
}

/**
 * Resolve `Authorization: Bearer <token>` to a Principal, or null: missing, wrong or revoked token, or an account
 * that is gone, disabled or signed out everywhere since the device was paired.
 */
export async function authenticate(
  req: Request,
  store: AuthStore = dbStore,
  now: Date = new Date(),
): Promise<Principal | null> {
  const m = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '');
  if (!m) return null;
  const token = m[1] as string;
  const row = await store.findActiveByHash(hashSecret(token));
  if (!row) return null;
  const user = await liveUser(row.userId, tokenVersion(token), store);
  if (!user) return null;
  await store.touch(row.id, now);
  return {
    login: row.ownerLogin,
    userId: user.id,
    displayName: user.displayName,
    tokenId: row.id,
    deviceName: row.deviceName,
    createdAt: row.createdAt,
  };
}

export async function revokeToken(tokenId: string, store: AuthStore = dbStore, now: Date = new Date()) {
  await store.revoke(tokenId, now);
}
