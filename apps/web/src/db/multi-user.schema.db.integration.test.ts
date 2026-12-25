// @vitest-environment node
// Multi-user tables and owner columns (defaults, uniques, CHECKs, on-delete rules) against a real, migrated
// Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every case runs in a transaction that is rolled back, so nothing is committed.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import {
  accountExports,
  aiCredentials,
  aiUsage,
  apiKeys,
  auditLog,
  driveInboxes,
  jobs,
  macros,
  oauthClients,
  oauthCodes,
  projects,
  userIdentities,
  userSettings,
  users,
} from '@/db/schema';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const rollback = new Error('rollback');

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function rolledBack(check: (tx: Tx) => Promise<void>) {
  await db
    .transaction(async (tx) => {
      await check(tx);
      throw rollback;
    })
    .catch((e: unknown) => {
      if (e !== rollback) throw e;
    });
}

/** A failing statement aborts a Postgres transaction, so each expected failure runs in its own savepoint. */
const refused = (tx: Tx, write: (sp: Tx) => Promise<unknown>) =>
  expect(tx.transaction(async (sp) => write(sp))).rejects.toThrow();

async function newUser(tx: Tx) {
  const [u] = await tx.insert(users).values({}).returning();
  if (!u) throw new Error('no user');
  return u;
}

const key = (userId: string) => ({
  userId,
  name: 'k',
  prefix: 'qk_cm_xxxx',
  tokenHash: randomUUID(),
  scope: 'course-mcp' as const,
});

describe.skipIf(!run)('multi-user schema (integration)', () => {
  afterAll(async () => {
    await getSql().end();
  });

  it('defaults a new user to role user at session version 0, not disabled', () =>
    rolledBack(async (tx) => {
      const u = await newUser(tx);
      expect(u).toMatchObject({ role: 'user', sessionVersion: 0, disabledAt: null, email: null });
      await refused(tx, (sp) => sp.insert(users).values({ role: 'owner' as never }));
    }));

  it('keys an identity by provider and account id, allowing one unbound bootstrap row per provider', () =>
    rolledBack(async (tx) => {
      const u = await newUser(tx);
      const identity = { userId: u.id, provider: `it-${randomUUID()}`, login: 'someone' };
      await tx.insert(userIdentities).values({ ...identity, providerAccountId: '1' });
      await refused(tx, (sp) => sp.insert(userIdentities).values({ ...identity, providerAccountId: '1' }));
      await tx.insert(userIdentities).values(identity);
      await refused(tx, (sp) => sp.insert(userIdentities).values({ ...identity, login: 'other' }));
      await tx.insert(userIdentities).values({ ...identity, provider: `it-${randomUUID()}` });
    }));

  it('stores an identity without a login, as Google sign-in has none', () =>
    rolledBack(async (tx) => {
      const u = await newUser(tx);
      const [row] = await tx
        .insert(userIdentities)
        .values({ userId: u.id, provider: `it-${randomUUID()}`, providerAccountId: 'sub-1' })
        .returning();
      expect(row?.login).toBeNull();
    }));

  it('checks key kind and scope, and keeps token hashes unique', () =>
    rolledBack(async (tx) => {
      const u = await newUser(tx);
      const [k] = await tx.insert(apiKeys).values(key(u.id)).returning();
      expect(k).toMatchObject({ kind: 'key', projectIds: null, revokedAt: null });
      await refused(tx, (sp) => sp.insert(apiKeys).values({ ...key(u.id), tokenHash: k?.tokenHash ?? '' }));
      await refused(tx, (sp) => sp.insert(apiKeys).values({ ...key(u.id), scope: 'all' as never }));
      await refused(tx, (sp) => sp.insert(apiKeys).values({ ...key(u.id), kind: 'root' as never }));
    }));

  it('allows one credential label per user and provider, with no secret columns for env credentials', () =>
    rolledBack(async (tx) => {
      const u = await newUser(tx);
      const credential = { userId: u.id, provider: 'openai', label: 'main', authKind: 'env' as const };
      const [c] = await tx.insert(aiCredentials).values(credential).returning();
      expect(c).toMatchObject({ status: 'unverified', ciphertext: null, last4: null });
      await refused(tx, (sp) => sp.insert(aiCredentials).values(credential));
      await refused(tx, (sp) =>
        sp.insert(aiCredentials).values({ ...credential, label: 'x', authKind: 'password' as never }),
      );
    }));

  it('lets one Drive folder be claimed by one user only', () =>
    rolledBack(async (tx) => {
      const a = await newUser(tx);
      const b = await newUser(tx);
      const folderId = `folder-${randomUUID()}`;
      await tx.insert(driveInboxes).values({ userId: a.id, folderId });
      await refused(tx, (sp) => sp.insert(driveInboxes).values({ userId: b.id, folderId }));
    }));

  it('refuses to delete a user who still owns a project', () =>
    rolledBack(async (tx) => {
      const u = await newUser(tx);
      const slug = `mu-${randomUUID()}`;
      await tx.insert(projects).values({ slug, name: slug, ownerUserId: u.id });
      await refused(tx, (sp) => sp.delete(users).where(eq(users.id, u.id)));
    }));

  it('on user deletion removes what is theirs and keeps jobs, usage and audit rows without them', () =>
    rolledBack(async (tx) => {
      const u = await newUser(tx);
      const [client] = await tx
        .insert(oauthClients)
        .values({ name: 'c', redirectUris: ['https://example.com/cb'], createdByUserId: u.id })
        .returning();
      if (!client) throw new Error('no client');
      await tx.insert(userSettings).values({ userId: u.id });
      await tx.insert(userIdentities).values({ userId: u.id, provider: `it-${randomUUID()}`, login: 'x' });
      await tx.insert(apiKeys).values({ ...key(u.id), oauthClientId: client.id });
      await tx.insert(oauthCodes).values({
        codeHash: randomUUID(),
        clientId: client.id,
        userId: u.id,
        resource: 'r',
        scope: 'course-mcp',
        codeChallenge: 'c',
        redirectUri: 'https://example.com/cb',
        expiresAt: new Date(),
      });
      await tx.insert(accountExports).values({ userId: u.id });
      await tx.insert(macros).values({ name: `m${randomUUID()}`, definition: 'x', userId: u.id });
      const [job] = await tx.insert(jobs).values({ type: 'it', userId: u.id }).returning();
      const [usage] = await tx.insert(aiUsage).values({ task: 'it', model: 'it', userId: u.id }).returning();
      const [audit] = await tx.insert(auditLog).values({ action: 'it', actorUserId: u.id }).returning();
      if (!job || !usage || !audit) throw new Error('no rows');

      await tx.delete(users).where(eq(users.id, u.id));

      for (const table of [userSettings, userIdentities, apiKeys, oauthCodes, accountExports, macros]) {
        expect(await tx.select().from(table).where(eq(table.userId, u.id))).toEqual([]);
      }
      const [keptJob] = await tx.select().from(jobs).where(eq(jobs.id, job.id));
      const [keptUsage] = await tx.select().from(aiUsage).where(eq(aiUsage.id, usage.id));
      const [keptAudit] = await tx.select().from(auditLog).where(eq(auditLog.id, audit.id));
      const [keptClient] = await tx.select().from(oauthClients).where(eq(oauthClients.id, client.id));
      expect(keptJob?.userId).toBeNull();
      expect(keptUsage?.userId).toBeNull();
      expect(keptAudit?.actorUserId).toBeNull();
      expect(keptClient?.createdByUserId).toBeNull();
    }));
});
