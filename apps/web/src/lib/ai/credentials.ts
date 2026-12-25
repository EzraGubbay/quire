// The store for users' AI provider credentials (ADR 0002). Every read and write of one credential is keyed on the
// owner's user id. A stored secret leaves only through `getCredentialForUse`, for the server's own provider calls;
// everything meant for a client is a `MaskedCredential`. No error from here carries a secret.
import { randomUUID } from 'node:crypto';
import { and, asc, count, eq, gt, inArray, isNotNull, notInArray } from 'drizzle-orm';
import { type AuthKind, isProviderId, PROVIDERS, type ProviderId } from '@/core/ai/registry';
import {
  fingerprint,
  type KeyRing,
  open,
  parseKeyRing,
  rewrap,
  type SealedSecret,
  seal,
} from '@/core/crypto/envelope';
import type { Viewer } from '@/core/identity/viewer';
import { db as appDb, type Db } from '@/db/client';
import { aiCredentials, users } from '@/db/schema';
import { writeAudit } from '@/lib/audit';
import { assertFetchableUrl } from '@/lib/mcp/safe-fetch';
import { CredentialError } from './credential-error';
import { aiMock } from './mock';
import { type VerifyTarget, verifyKey } from './verify-key';

export { CredentialError };

export const KEYS_ENV = 'QUIRE_CREDENTIALS_KEYS';
/** `redact` cannot strip anything shorter from a log line, so such a secret is not accepted. */
const MIN_SECRET_LENGTH = 6;
const MAX_SECRET_LENGTH = 4096;
const MAX_LABEL_LENGTH = 64;
const SECRET_CHARS = /^[\x21-\x7e]+$/;

/** The only server variables an `env` credential may name; anything else would let a secret be sent elsewhere. */
const ENV_VARS: Readonly<Partial<Record<ProviderId, string>>> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  'openai-compatible': 'OPENAI_API_KEY',
  'claude-sub': 'CLAUDE_CODE_OAUTH_TOKEN',
};

export interface CredentialDeps {
  db: Db;
  env: Record<string, string | undefined>;
  verify(target: VerifyTarget): Promise<void>;
}

const defaults = (): CredentialDeps => ({
  db: appDb,
  env: process.env,
  verify: async (target) => {
    if (!aiMock()) await verifyKey(target);
  },
});

/** Who owns the credentials being touched: the viewer, or for background work the job's user. */
export type Owner = Pick<Viewer, 'userId'>;

export interface SaveCredentialInput {
  provider: string;
  /** Saving under a label that exists for this provider replaces that credential. */
  label: string;
  authKind: AuthKind;
  secret?: string;
  /** Only for providers whose URL the user supplies. */
  baseUrl?: string;
}

export interface MaskedCredential {
  id: string;
  provider: string;
  label: string;
  authKind: AuthKind;
  baseUrl: string | null;
  last4: string | null;
  status: string;
  lastVerifiedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UsableCredential {
  id: string;
  provider: ProviderId;
  authKind: AuthKind;
  baseUrl: string | null;
  /** Null only for an endpoint that needs no key. Keep it in memory: never log it or put it in a job payload. */
  secret: string | null;
}

// Named columns, so a new secret-bearing column never reaches a client by default.
const masked = {
  id: aiCredentials.id,
  provider: aiCredentials.provider,
  label: aiCredentials.label,
  authKind: aiCredentials.authKind,
  baseUrl: aiCredentials.baseUrl,
  last4: aiCredentials.last4,
  status: aiCredentials.status,
  lastVerifiedAt: aiCredentials.lastVerifiedAt,
  lastError: aiCredentials.lastError,
  createdAt: aiCredentials.createdAt,
  updatedAt: aiCredentials.updatedAt,
};

/** The configured key ring, or null when there is none. A malformed one throws (its message holds no key). */
export function loadKeyRing(env: Record<string, string | undefined> = process.env): KeyRing | null {
  return parseKeyRing(env[KEYS_ENV]);
}

function ringForSaving(env: CredentialDeps['env']): KeyRing {
  let ring: KeyRing | null = null;
  try {
    ring = loadKeyRing(env);
  } catch {
    throw new CredentialError(
      `Provider keys cannot be saved: the server's ${KEYS_ENV} setting is not valid. Ask the administrator.`,
    );
  }
  if (!ring)
    throw new CredentialError(
      `Provider keys cannot be saved: the server has no ${KEYS_ENV} setting. Ask the administrator.`,
    );
  return ring;
}

async function isAdminUser(db: Db, userId: string): Promise<boolean> {
  const [user] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
  return user?.role === 'admin';
}

function checkBaseUrl(provider: ProviderId, authKind: AuthKind, raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!PROVIDERS[provider].userBaseUrl) {
    if (value) throw new CredentialError('This provider does not take a custom URL.');
    return null;
  }
  if (!value) throw new CredentialError('Enter the URL of the endpoint.');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CredentialError('That is not a valid URL.');
  }
  // The URL is shown back to the user, so it may not carry a credential anywhere.
  if (url.username || url.password || url.search || url.hash)
    throw new CredentialError('The URL may not hold a user name, password, query or fragment.');
  // A user's endpoint must be a public https one. The admin's env setup may point at a private one.
  if (authKind !== 'env') assertFetchableUrl(value);
  else if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new CredentialError('The URL must start with http or https.');
  return value;
}

function checkSecret(provider: ProviderId, raw: string | undefined): string | null {
  const secret = raw?.trim();
  if (!secret) {
    if (PROVIDERS[provider].secretOptional) return null;
    throw new CredentialError('Enter the key.');
  }
  if (secret.length < MIN_SECRET_LENGTH || secret.length > MAX_SECRET_LENGTH || !SECRET_CHARS.test(secret))
    throw new CredentialError('That does not look like a key: check that it was copied completely.');
  return secret;
}

/**
 * Refuses a key this user already saved for the same endpoint under another name. A fingerprint is comparable only
 * under the key that made it, so each row is checked with its own; a row whose key has left the ring is skipped.
 */
async function refuseDuplicate(
  db: Db,
  ring: KeyRing,
  owner: Owner,
  input: { provider: ProviderId; label: string; baseUrl: string | null; secret: string },
): Promise<void> {
  const rows = await db
    .select({
      label: aiCredentials.label,
      baseUrl: aiCredentials.baseUrl,
      kekId: aiCredentials.kekId,
      fingerprint: aiCredentials.fingerprint,
    })
    .from(aiCredentials)
    .where(and(eq(aiCredentials.userId, owner.userId), eq(aiCredentials.provider, input.provider)));
  const same = rows.find(
    (row) =>
      row.label !== input.label &&
      row.baseUrl === input.baseUrl &&
      row.kekId !== null &&
      ring.keyIds.includes(row.kekId) &&
      row.fingerprint === fingerprint(ring, input.secret, row.kekId),
  );
  if (same) throw new CredentialError(`This key is already saved as "${same.label}".`);
}

/** Verifies the key with its provider, then stores it encrypted. */
export async function saveCredential(
  viewer: Owner,
  input: SaveCredentialInput,
  overrides: Partial<CredentialDeps> = {},
): Promise<MaskedCredential> {
  const deps = { ...defaults(), ...overrides };
  const { authKind } = input;
  const provider = input.provider;
  if (!isProviderId(provider)) throw new CredentialError('Unknown provider.');

  let envVar: string | null = null;
  let ring: KeyRing | null = null;
  let secret: string | null = null;
  if (authKind === 'env') {
    // The role is read from the user row: a role carried by a session is only a hint.
    if (!(await isAdminUser(deps.db, viewer.userId)))
      throw new CredentialError("Only an administrator can use the server's own keys.");
    envVar = ENV_VARS[provider] ?? null;
    if (!envVar) throw new CredentialError('This provider has no server key.');
    if (input.secret) throw new CredentialError('A server key is read from the server, not entered here.');
    secret = deps.env[envVar] || null;
    if (!secret) throw new CredentialError(`The server has no ${envVar} setting.`);
  } else {
    if (!PROVIDERS[provider].auth.includes(authKind))
      throw new CredentialError('This provider cannot be connected that way.');
    ring = ringForSaving(deps.env);
    secret = checkSecret(provider, input.secret);
  }

  const label = input.label.trim();
  if (!label || label.length > MAX_LABEL_LENGTH)
    throw new CredentialError(`Give the key a name of at most ${MAX_LABEL_LENGTH} characters.`);
  const baseUrl = checkBaseUrl(provider, authKind, input.baseUrl);
  if (secret && (label.includes(secret) || baseUrl?.includes(secret)))
    throw new CredentialError('The name and the URL may not contain the key.');

  if (ring && secret) await refuseDuplicate(deps.db, ring, viewer, { provider, label, baseUrl, secret });

  // The CLI has no endpoint to ask, and a private endpoint of the admin's is out of the guarded request's reach.
  const verifiable =
    PROVIDERS[provider].transport !== 'claude-cli' &&
    !(authKind === 'env' && PROVIDERS[provider].userBaseUrl);
  if (verifiable) await deps.verify({ provider, baseUrl, secret });

  return deps.db.transaction(async (tx) => {
    const sameName = and(
      eq(aiCredentials.userId, viewer.userId),
      eq(aiCredentials.provider, provider),
      eq(aiCredentials.label, label),
    );
    const [existing] = await tx
      .select({ id: aiCredentials.id })
      .from(aiCredentials)
      .where(sameName)
      .for('update');
    // The id is part of what the encryption is bound to, so it is fixed before sealing.
    const id = existing?.id ?? randomUUID();
    const sealed =
      ring && secret ? seal(ring, secret, { credentialId: id, userId: viewer.userId, provider }) : null;
    const values = {
      authKind,
      baseUrl,
      envVar,
      ciphertext: sealed?.ciphertext ?? null,
      nonce: sealed?.nonce ?? null,
      wrappedDek: sealed?.wrappedDek ?? null,
      dekNonce: sealed?.dekNonce ?? null,
      kekId: sealed?.kekId ?? null,
      fingerprint: sealed?.fingerprint ?? null,
      last4: sealed && secret ? secret.slice(-4) : null,
      status: verifiable ? 'ok' : 'unverified',
      lastVerifiedAt: verifiable ? new Date() : null,
      lastError: null,
      updatedAt: new Date(),
    };
    const [row] = existing
      ? await tx.update(aiCredentials).set(values).where(sameName).returning(masked)
      : await tx
          .insert(aiCredentials)
          .values({ ...values, id, userId: viewer.userId, provider, label })
          .onConflictDoNothing()
          .returning(masked);
    if (!row) throw new CredentialError('This key was changed at the same time. Try again.');
    await writeAudit(tx, {
      actorUserId: viewer.userId,
      action: 'credential.save',
      targetType: 'ai_credential',
      targetId: id,
      meta: { provider, authKind, replaced: Boolean(existing) },
    });
    return row;
  });
}

export async function listCredentials(viewer: Owner, deps: { db?: Db } = {}): Promise<MaskedCredential[]> {
  return (deps.db ?? appDb)
    .select(masked)
    .from(aiCredentials)
    .where(eq(aiCredentials.userId, viewer.userId))
    .orderBy(asc(aiCredentials.createdAt), asc(aiCredentials.id));
}

/** False when the viewer has no such credential. */
export async function deleteCredential(viewer: Owner, id: string, deps: { db?: Db } = {}): Promise<boolean> {
  return (deps.db ?? appDb).transaction(async (tx) => {
    const [row] = await tx
      .delete(aiCredentials)
      .where(and(eq(aiCredentials.id, id), eq(aiCredentials.userId, viewer.userId)))
      .returning({ provider: aiCredentials.provider, authKind: aiCredentials.authKind });
    if (!row) return false;
    await writeAudit(tx, {
      actorUserId: viewer.userId,
      action: 'credential.delete',
      targetType: 'ai_credential',
      targetId: id,
      meta: row,
    });
    return true;
  });
}

function sealedOf(row: typeof aiCredentials.$inferSelect): SealedSecret | null {
  const { ciphertext, nonce, wrappedDek, dekNonce, kekId, fingerprint: print } = row;
  if (!ciphertext || !nonce || !wrappedDek || !dekNonce || !kekId) return null;
  return { ciphertext, nonce, wrappedDek, dekNonce, kekId, fingerprint: print ?? '' };
}

const unreadable = () => new CredentialError('This saved key can no longer be read. Enter it again.');

/** The credential with its secret, for a provider call on the owner's behalf. Null when the owner has none. */
export async function getCredentialForUse(
  owner: Owner,
  id: string,
  overrides: Partial<Pick<CredentialDeps, 'db' | 'env'>> = {},
): Promise<UsableCredential | null> {
  const deps = { ...defaults(), ...overrides };
  const [row] = await deps.db
    .select()
    .from(aiCredentials)
    .where(and(eq(aiCredentials.id, id), eq(aiCredentials.userId, owner.userId)));
  if (!row || !isProviderId(row.provider)) return null;
  const { provider, authKind, baseUrl } = row;
  const use = (secret: string | null) => ({ id: row.id, provider, authKind, baseUrl, secret });

  if (authKind === 'env') {
    // Checked again on every use, so a demoted administrator loses the server's keys at once.
    if (!(await isAdminUser(deps.db, owner.userId)))
      throw new CredentialError("Only an administrator can use the server's own keys.");
    const secret = row.envVar === ENV_VARS[provider] && row.envVar ? deps.env[row.envVar] : undefined;
    if (!secret) throw new CredentialError("The server's key for this provider is not set.");
    return use(secret);
  }

  const sealed = sealedOf(row);
  if (!sealed) {
    if (PROVIDERS[provider].secretOptional && !row.ciphertext) return use(null);
    throw unreadable();
  }
  try {
    const ring = loadKeyRing(deps.env);
    if (!ring) throw unreadable();
    return use(open(ring, sealed, { credentialId: row.id, userId: row.userId, provider }));
  } catch {
    throw unreadable();
  }
}

export interface RewrapResult {
  rewrapped: number;
  /** Rows that could not be opened; they stay as they are. */
  failed: number;
  /** Rows whose key is not in the ring any more. */
  stranded: number;
}

/**
 * Moves every data key to the active key of the ring. Idempotent. Each row is written with a compare-and-set on what
 * was read, so a credential saved again in the meantime is left alone.
 */
export async function rewrapCredentials(
  ring: KeyRing,
  opts: { db?: Db; batchSize?: number; signal?: AbortSignal } = {},
): Promise<RewrapResult> {
  const { db = appDb, batchSize = 100, signal } = opts;
  const result: RewrapResult = { rewrapped: 0, failed: 0, stranded: 0 };

  const [unknown] = await db
    .select({ n: count() })
    .from(aiCredentials)
    .where(and(isNotNull(aiCredentials.kekId), notInArray(aiCredentials.kekId, [...ring.keyIds])));
  result.stranded = unknown?.n ?? 0;

  const old = ring.keyIds.filter((id) => id !== ring.activeId);
  if (old.length === 0) return result;
  let after: string | undefined;
  for (;;) {
    signal?.throwIfAborted();
    const rows = await db
      .select()
      .from(aiCredentials)
      .where(and(inArray(aiCredentials.kekId, old), after ? gt(aiCredentials.id, after) : undefined))
      .orderBy(asc(aiCredentials.id))
      .limit(batchSize);
    for (const row of rows) {
      after = row.id;
      const sealed = sealedOf(row);
      let next: SealedSecret;
      try {
        if (!sealed) throw new Error('incomplete row');
        next = rewrap(ring, sealed, { credentialId: row.id, userId: row.userId, provider: row.provider });
      } catch {
        result.failed++;
        continue;
      }
      const written = await db
        .update(aiCredentials)
        .set({
          wrappedDek: next.wrappedDek,
          dekNonce: next.dekNonce,
          kekId: next.kekId,
          fingerprint: next.fingerprint,
        })
        .where(
          and(
            eq(aiCredentials.id, row.id),
            eq(aiCredentials.kekId, sealed.kekId),
            // An instance still on the old ring can save again under the same key id.
            eq(aiCredentials.wrappedDek, sealed.wrappedDek),
          ),
        )
        .returning({ id: aiCredentials.id });
      result.rewrapped += written.length;
    }
    if (rows.length < batchSize) return result;
  }
}
