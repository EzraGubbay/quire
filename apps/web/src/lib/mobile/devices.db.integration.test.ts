// @vitest-environment node
// Two accounts against a real database: pairing records the account, a device belongs to it alone, and a
// disabled or signed-out account's devices are refused. Run with QUIRE_DB_TESTS=1.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '@/db/client';
import { mobilePairingCodes, mobileTokens, users } from '@/db/schema';
import { expectIsolated, expectOwnOnly } from '@/lib/testing/isolation';
import { seedTwoUsers, type TwoUsers, type UserFixture } from '@/lib/testing/two-users';
import { authenticate, createPairingCode, exchangePairingCode, hashSecret } from './auth';
import { listDevices, revokeOwnedDevice } from './devices';

vi.hoisted(() => {
  process.env.FILES_DIR ||= `${process.env.TMPDIR ?? '/tmp'}/quire-iso-devices-${process.pid}`;
});
vi.mock('@/auth', () => ({ AUTH_MODE: 'GitHub', auth: async () => null }));

const bearer = (token: string) =>
  new Request('http://localhost/api/mobile/v1/me', { headers: { authorization: `Bearer ${token}` } });
const ownerOf = (u: UserFixture) => ({ userId: u.viewer.userId, login: u.account.login });

async function pair(u: UserFixture) {
  const { code } = await createPairingCode(ownerOf(u));
  const paired = await exchangePairingCode(code, `Extra ${u.marker}`);
  if (!paired) throw new Error('pairing failed');
  return { code, ...paired };
}

describe.skipIf(!process.env.QUIRE_DB_TESTS)('mobile devices are per account', () => {
  let world: TwoUsers;
  beforeAll(async () => {
    world = await seedTwoUsers();
  });
  afterAll(async () => {
    await world.cleanup();
  });

  it('writes the account on the pairing code and the token', async () => {
    const { a } = world;
    const { code, device, token } = await pair(a);
    const [codeRow] = await db
      .select({ userId: mobilePairingCodes.userId })
      .from(mobilePairingCodes)
      .where(eq(mobilePairingCodes.codeHash, hashSecret(code)));
    const [tokenRow] = await db
      .select({ userId: mobileTokens.userId })
      .from(mobileTokens)
      .where(eq(mobileTokens.id, device.id));
    expect(codeRow?.userId).toBe(a.viewer.userId);
    expect(tokenRow?.userId).toBe(a.viewer.userId);
    expect(await authenticate(bearer(token))).toMatchObject({
      userId: a.viewer.userId,
      displayName: a.marker,
      login: a.account.login,
    });
  });

  it("lists only the viewer's devices", async () => {
    await expectOwnOnly(world, {
      surface: 'mobile.listDevices',
      list: (viewer) => listDevices({ userId: viewer.userId, login: 'unused' }),
    });
  });

  it('lists by account even when two accounts carry one login', async () => {
    const { a, b } = world;
    const devices = await listDevices({ userId: a.viewer.userId, login: b.account.login });
    expect(devices.map((d) => d.id)).toContain(a.account.deviceId);
    expect(devices.map((d) => d.id)).not.toContain(b.account.deviceId);
  });

  it('refuses the device of a signed-out, then disabled, account, and leaves the other working', async () => {
    const a = await pair(world.a);
    const b = await pair(world.b);
    const id = world.b.viewer.userId;
    await db.update(users).set({ sessionVersion: 1 }).where(eq(users.id, id));
    expect(await authenticate(bearer(b.token))).toBeNull();
    const again = await pair(world.b);
    expect(await authenticate(bearer(again.token))).not.toBeNull();
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, id));
    expect(await authenticate(bearer(again.token))).toBeNull();
    expect(await authenticate(bearer(a.token))).not.toBeNull();
  });

  // Destructive: the control revokes A's seeded device, so it runs last.
  it("cannot revoke another account's device", async () => {
    await expectIsolated(world, {
      surface: 'mobile.revokeOwnedDevice',
      call: ({ viewer, target }) =>
        revokeOwnedDevice({ userId: viewer.userId, login: 'unused' }, target.account.deviceId),
    });
  });
});
