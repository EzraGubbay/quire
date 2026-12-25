// @vitest-environment node
// The credential store against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every case runs in a transaction that is rolled back, so nothing is committed.
import { randomBytes, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fingerprint } from '@/core/crypto/envelope';
import { type Db, db, getSql } from '@/db/client';
import { aiCredentials, auditLog, users } from '@/db/schema';
import {
  type CredentialDeps,
  deleteCredential,
  getCredentialForUse,
  listCredentials,
  loadKeyRing,
  rewrapCredentials,
  type SaveCredentialInput,
  saveCredential,
} from './credentials';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const rollback = new Error('rollback');

const K1 = `k1:${randomBytes(32).toString('base64')}`;
const K2 = `k2:${randomBytes(32).toString('base64')}`;
const SECRET = 'sk-test-store-A-0123456789abcdefWXYZ';
const SERVER_SECRET = 'sk-test-server-0123456789abcdefQRST';

interface World {
  tx: Db;
  a: { userId: string };
  b: { userId: string };
  admin: { userId: string };
  deps: CredentialDeps;
  verify: ReturnType<typeof vi.fn<CredentialDeps['verify']>>;
  save(
    who: { userId: string },
    input?: Partial<SaveCredentialInput>,
    env?: Record<string, string>,
  ): ReturnType<typeof saveCredential>;
}

async function scoped(fn: (w: World) => Promise<void>) {
  await db
    .transaction(async (t) => {
      const tx = t as unknown as Db;
      const make = async (role: 'admin' | 'user') => {
        const [row] = await tx.insert(users).values({ role }).returning();
        return { userId: row!.id };
      };
      const [a, b, admin] = [await make('user'), await make('user'), await make('admin')];
      const verify = vi.fn<CredentialDeps['verify']>(async () => {});
      const deps: CredentialDeps = {
        db: tx,
        env: { QUIRE_CREDENTIALS_KEYS: K1, OPENAI_API_KEY: SERVER_SECRET },
        verify,
      };
      const save: World['save'] = (who, input = {}, env) =>
        saveCredential(
          who,
          { provider: 'openai', label: 'main', authKind: 'api_key', secret: SECRET, ...input },
          env ? { ...deps, env } : deps,
        );
      await fn({ tx, a, b, admin, deps, verify, save });
      throw rollback;
    })
    .catch((e) => {
      if (e !== rollback) throw e;
    });
}

const stored = async (tx: Db, id: string) => {
  const [row] = await tx.select().from(aiCredentials).where(eq(aiCredentials.id, id));
  return row!;
};
const failureOf = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e: Error) => e,
  );
const flat = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (x?.type === 'Buffer' ? Buffer.from(x.data).toString('latin1') : x));

describe.skipIf(!run)('credential store (integration)', () => {
  const logged: unknown[] = [];
  beforeEach(() => {
    logged.length = 0;
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, method).mockImplementation((...args) => void logged.push(args.map(String)));
  });
  afterEach(() => {
    expect(flat(logged)).not.toContain(SECRET);
    expect(flat(logged)).not.toContain(SERVER_SECRET);
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await getSql().end();
  });

  it('verifies, seals and returns only the last four characters', () =>
    scoped(async ({ tx, a, deps, verify, save }) => {
      const saved = await save(a);
      expect(verify).toHaveBeenCalledWith({ provider: 'openai', baseUrl: null, secret: SECRET });
      expect(saved).toMatchObject({ provider: 'openai', label: 'main', last4: 'WXYZ', status: 'ok' });
      const listed = await listCredentials(a, { db: tx });
      for (const out of [saved, listed]) {
        expect(flat(out)).not.toContain(SECRET);
        for (const key of ['ciphertext', 'wrappedDek', 'fingerprint', 'envVar'])
          expect(flat(out)).not.toContain(key);
      }
      expect(flat(await stored(tx, saved.id))).not.toContain(SECRET);
      expect((await getCredentialForUse(a, saved.id, deps))?.secret).toBe(SECRET);
      const audit = await tx.select().from(auditLog).where(eq(auditLog.targetId, saved.id));
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actorUserId: a.userId, action: 'credential.save' });
      expect(flat(audit)).not.toContain(SECRET);
    }));

  it('keeps one user out of the other user’s credentials', () =>
    scoped(async ({ tx, a, b, deps, save }) => {
      const mine = await save(a);
      expect(await listCredentials(b, { db: tx })).toEqual([]);
      expect(await getCredentialForUse(b, mine.id, deps)).toBeNull();
      expect(await deleteCredential(b, mine.id, { db: tx })).toBe(false);
      // The same name and the same key are B's own business: no clash, and no hint that A has them.
      const theirs = await save(b);
      expect(theirs.id).not.toBe(mine.id);
      expect((await listCredentials(a, { db: tx })).map((c) => c.id)).toEqual([mine.id]);
      expect(await deleteCredential(a, mine.id, { db: tx })).toBe(true);
      expect((await listCredentials(b, { db: tx })).map((c) => c.id)).toEqual([theirs.id]);
    }));

  it('replaces the key saved under the same name, keeping its id', () =>
    scoped(async ({ a, deps, save }) => {
      const first = await save(a);
      const second = await save(a, { secret: 'sk-test-store-replacement-7777' });
      expect(second).toMatchObject({ id: first.id, last4: '7777' });
      expect((await getCredentialForUse(a, first.id, deps))?.secret).toBe('sk-test-store-replacement-7777');
    }));

  it('saves nothing when the provider refuses the key', () =>
    scoped(async ({ tx, a, verify, save }) => {
      verify.mockRejectedValueOnce(new Error('rejected'));
      await failureOf(save(a));
      expect(await listCredentials(a, { db: tx })).toEqual([]);
    }));

  it.each([
    ['a short key', { secret: 'abc12' }],
    ['a key with a space', { secret: 'sk-test with space' }],
    ['no key', { secret: '' }],
    ['an unknown provider', { provider: 'nope' }],
    ['a sign-in the provider lacks', { authKind: 'oauth' as const }],
    ['a URL on a fixed provider', { baseUrl: 'https://llm.example.com' }],
    ['a name holding the key', { label: `key ${SECRET}` }],
    ['a URL with a query', { provider: 'openai-compatible', baseUrl: 'https://llm.example.com/v1?key=x' }],
    ['a private URL', { provider: 'openai-compatible', baseUrl: 'https://192.168.1.5/v1' }],
    ['a plain http URL', { provider: 'openai-compatible', baseUrl: 'http://llm.example.com/v1' }],
  ])('refuses %s before calling the provider', (_name, input) =>
    scoped(async ({ tx, a, verify, save }) => {
      const err = await failureOf(save(a, input));
      expect(err.name).toMatch(/CredentialError|UserFacingError/);
      expect(err.message).not.toContain(SECRET);
      expect(verify).not.toHaveBeenCalled();
      expect(await listCredentials(a, { db: tx })).toEqual([]);
    }),
  );

  it('stores an endpoint that needs no key', () =>
    scoped(async ({ a, deps, save }) => {
      const saved = await save(a, {
        provider: 'openai-compatible',
        baseUrl: 'https://llm.example.com/v1',
        secret: undefined,
      });
      expect(saved.last4).toBeNull();
      expect((await getCredentialForUse(a, saved.id, deps))?.secret).toBeNull();
    }));

  it.each([
    ['no key ring', {}],
    ['a malformed key ring', { QUIRE_CREDENTIALS_KEYS: 'not-a-ring' }],
  ])('refuses to save with %s, without echoing the setting', (_name, env) =>
    scoped(async ({ a, verify, save }) => {
      const err = await failureOf(save(a, {}, env as Record<string, string>));
      expect(err.name).toBe('CredentialError');
      expect(err.message).toContain('QUIRE_CREDENTIALS_KEYS');
      expect(err.message).not.toContain('not-a-ring');
      expect(verify).not.toHaveBeenCalled();
    }),
  );

  it('refuses the same key under a second name, also after a rotation', () =>
    scoped(async ({ a, save }) => {
      await save(a);
      expect((await failureOf(save(a, { label: 'again' }))).message).toContain('"main"');
      // Mid-rotation: the row is still on k1 while k2 is active.
      const rotating = { QUIRE_CREDENTIALS_KEYS: `${K2},${K1}` };
      expect((await failureOf(save(a, { label: 'again' }, rotating))).message).toContain('"main"');
      // The row's key has left the ring: it cannot be compared, and it does not block.
      await expect(save(a, { label: 'again' }, { QUIRE_CREDENTIALS_KEYS: K2 })).resolves.toMatchObject({
        label: 'again',
      });
    }));

  it('rewraps onto the active key and persists the new fingerprint', () =>
    scoped(async ({ tx, a, b, save, deps }) => {
      const one = await save(a);
      const two = await save(b);
      const before = await stored(tx, one.id);
      const env = { QUIRE_CREDENTIALS_KEYS: `${K2},${K1}` };
      const ring = loadKeyRing(env)!;
      const result = await rewrapCredentials(ring, { db: tx, batchSize: 1 });
      expect(result.rewrapped).toBeGreaterThanOrEqual(2);
      const after = await stored(tx, one.id);
      expect(after.kekId).toBe('k2');
      expect(after.fingerprint).toBe(fingerprint(ring, SECRET, 'k2'));
      expect(after.fingerprint).not.toBe(before.fingerprint);
      expect(after.ciphertext).toEqual(before.ciphertext);
      expect(after.updatedAt).toEqual(before.updatedAt);
      // The old key can now be removed.
      const only = { ...deps, env: { QUIRE_CREDENTIALS_KEYS: K2 } };
      expect((await getCredentialForUse(a, one.id, only))?.secret).toBe(SECRET);
      expect((await getCredentialForUse(b, two.id, only))?.secret).toBe(SECRET);
      expect((await rewrapCredentials(ring, { db: tx })).rewrapped).toBe(0);
    }));

  it('leaves a key saved again while it was being rewrapped', () =>
    scoped(async ({ tx, a, deps, save }) => {
      const saved = await save(a);
      // Save again, still on k1, between the job's read and its write.
      const racing = {
        select: tx.select.bind(tx),
        update: (table: typeof aiCredentials) => ({
          set: (values: object) => ({
            where: (condition: Parameters<ReturnType<ReturnType<Db['update']>['set']>['where']>[0]) => ({
              returning: async () => {
                await save(a, { secret: 'sk-test-store-saved-meanwhile' });
                return tx.update(table).set(values).where(condition).returning({ id: table.id });
              },
            }),
          }),
        }),
      } as unknown as Db;
      const ring = loadKeyRing({ QUIRE_CREDENTIALS_KEYS: `${K2},${K1}` })!;
      expect((await rewrapCredentials(ring, { db: racing })).rewrapped).toBe(0);
      expect((await stored(tx, saved.id)).kekId).toBe('k1');
      expect((await getCredentialForUse(a, saved.id, deps))?.secret).toBe('sk-test-store-saved-meanwhile');
    }));

  it('counts rows it cannot move and leaves them alone', () =>
    scoped(async ({ tx, a, save }) => {
      const broken = await save(a);
      await tx
        .update(aiCredentials)
        .set({ wrappedDek: randomBytes(48) })
        .where(eq(aiCredentials.id, broken.id));
      const moved = await rewrapCredentials(loadKeyRing({ QUIRE_CREDENTIALS_KEYS: `${K2},${K1}` })!, {
        db: tx,
      });
      expect(moved.failed).toBe(1);
      expect((await stored(tx, broken.id)).kekId).toBe('k1');
      const gone = await rewrapCredentials(loadKeyRing({ QUIRE_CREDENTIALS_KEYS: K2 })!, { db: tx });
      expect(gone.stranded).toBeGreaterThanOrEqual(1);
    }));

  it('says so when a saved key can no longer be read', () =>
    scoped(async ({ a, deps, save }) => {
      const saved = await save(a);
      for (const env of [{}, { QUIRE_CREDENTIALS_KEYS: K2 }]) {
        const err = await failureOf(getCredentialForUse(a, saved.id, { ...deps, env }));
        expect(err.name).toBe('CredentialError');
      }
    }));

  it('lets only an administrator use a server key, and never stores it', () =>
    scoped(async ({ tx, a, admin, deps, save }) => {
      const env = { authKind: 'env' as const, secret: undefined, label: 'server' };
      expect((await failureOf(save(a, env))).name).toBe('CredentialError');

      // Works with no key ring: nothing is encrypted.
      const saved = await save(admin, env, { OPENAI_API_KEY: SERVER_SECRET });
      expect(saved).toMatchObject({ authKind: 'env', last4: null });
      expect(flat(saved)).not.toContain(SERVER_SECRET);
      const row = await stored(tx, saved.id);
      expect(row).toMatchObject({ envVar: 'OPENAI_API_KEY', ciphertext: null });
      expect((await getCredentialForUse(admin, saved.id, deps))?.secret).toBe(SERVER_SECRET);

      await tx.update(users).set({ role: 'user' }).where(eq(users.id, admin.userId));
      expect((await failureOf(getCredentialForUse(admin, saved.id, deps))).name).toBe('CredentialError');
    }));

  it('reads no server variable but the provider’s own', () =>
    scoped(async ({ tx, admin, deps, save }) => {
      const saved = await save(admin, { authKind: 'env', secret: undefined });
      await tx.update(aiCredentials).set({ envVar: 'AUTH_SECRET' }).where(eq(aiCredentials.id, saved.id));
      const env = { ...deps.env, AUTH_SECRET: randomUUID() };
      expect((await failureOf(getCredentialForUse(admin, saved.id, { ...deps, env }))).name).toBe(
        'CredentialError',
      );
    }));
});
