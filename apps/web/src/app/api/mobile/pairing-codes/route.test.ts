// @vitest-environment node
// The pairing route resolves its owner through currentWebLogin, so these cases also cover that function.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ mode: 'GitHub' as string, session: null as unknown }));
vi.mock('@/auth', () => ({
  get AUTH_MODE() {
    return h.mode;
  },
  auth: async () => h.session,
}));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('@/lib/users', async () => (await import('@/lib/testing/accounts')).usersModuleDouble);
const mint = vi.hoisted(() =>
  vi.fn(async (_owner: unknown) => ({ code: 'ABCD2345', expiresAt: new Date(0) })),
);
vi.mock('@/lib/mobile/auth', () => ({ createPairingCode: mint, revokeToken: vi.fn() }));

import { accountSession, DISABLED_ID, OTHER_ID, OWNER_ID } from '@/lib/testing/accounts';
import { POST } from './route';

const sess = (login?: string) => ({ user: { login } });

describe('POST /api/mobile/pairing-codes', () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.ALLOWED_GITHUB_LOGIN;
    process.env.ALLOWED_GITHUB_LOGIN = 'Owner';
    h.mode = 'GitHub';
    h.session = null;
    mint.mockClear();
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.ALLOWED_GITHUB_LOGIN;
    else process.env.ALLOWED_GITHUB_LOGIN = saved;
  });

  it.each([
    ['mode none', 'none', null, { userId: OWNER_ID, login: 'local' }],
    ['the owner account', 'GitHub', accountSession(OWNER_ID, 'Owner'), { userId: OWNER_ID, login: 'Owner' }],
    [
      'another live account',
      'GitHub',
      accountSession(OTHER_ID, 'mallory'),
      { userId: OTHER_ID, login: 'mallory' },
    ],
  ])('%s mints a code for %s', async (_n, mode, session, expected) => {
    h.mode = mode;
    h.session = session;
    const res = await POST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: 'ABCD2345', expiresAt: new Date(0).toISOString() });
    expect(mint).toHaveBeenCalledWith(expected);
  });

  it.each([
    ['a login-only session (before accounts)', sess('Owner')],
    ['a session without a login', sess(undefined)],
    ['a disabled account', accountSession(DISABLED_ID, 'gone')],
    ['a revoked session', accountSession(OWNER_ID, 'Owner', { sv: 1 })],
    ['no session', null],
  ])('refuses %s', async (_n, session) => {
    h.session = session;
    const res = await POST();
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe('unauthorized');
    expect(mint).not.toHaveBeenCalled();
  });

  it('an account session does not depend on ALLOWED_GITHUB_LOGIN', async () => {
    delete process.env.ALLOWED_GITHUB_LOGIN;
    h.session = accountSession(OWNER_ID, 'Owner');
    const res = await POST();
    expect(res.status).toBe(200);
    expect(mint).toHaveBeenCalledWith({ userId: OWNER_ID, login: 'Owner' });
  });
});
