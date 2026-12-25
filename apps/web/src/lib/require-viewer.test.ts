// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  session: null as unknown,
  headers: {} as Record<string, string>,
  cookies: {} as Record<string, string>,
  authCalls: 0,
  localAdmin: vi.fn(),
  oldestAdmin: vi.fn(),
}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(h.headers),
  cookies: async () => ({ get: (k: string) => (k in h.cookies ? { value: h.cookies[k] } : undefined) }),
}));
vi.mock('@/auth', () => ({
  auth: async () => {
    h.authCalls++;
    return h.session;
  },
}));
vi.mock('@/lib/users', async () => {
  const { testUserStore } = await import('@/lib/testing/accounts');
  const store = { ...testUserStore, ensureLocalAdmin: h.localAdmin, oldestAdmin: h.oldestAdmin };
  return { sharedUserStore: () => store };
});

import { accountSession, DISABLED_ID, OTHER_ID, OWNER_ID, TEST_ACCOUNTS } from '@/lib/testing/accounts';

const OWNER_ROW = TEST_ACCOUNTS[0];
const ENV = ['AUTH_MODE', 'QUIRE_API_KEY', 'QUIRE_TEST_AUTH', 'QUIRE_ALLOW_NO_AUTH', 'NODE_ENV'] as const;
const saved: Partial<Record<(typeof ENV)[number], string | undefined>> = {};

async function load() {
  vi.resetModules();
  return import('./require-viewer');
}

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  process.env.AUTH_MODE = 'github';
  process.env.QUIRE_API_KEY = 'master';
  delete process.env.QUIRE_TEST_AUTH;
  h.session = null;
  h.headers = {};
  h.cookies = {};
  h.authCalls = 0;
  h.localAdmin.mockReset().mockResolvedValue(OWNER_ROW);
  h.oldestAdmin.mockReset().mockResolvedValue(OWNER_ROW);
});
afterEach(() => {
  const env = process.env as Record<string, string | undefined>;
  for (const k of ENV) {
    if (saved[k] === undefined) delete env[k];
    else env[k] = saved[k];
  }
});

describe('requireViewer', () => {
  it('a live session is the viewer, with the role from the account row', async () => {
    h.session = accountSession(OTHER_ID, 'mallory', { role: 'admin' });
    const { requireViewer } = await load();
    expect(await requireViewer()).toEqual({ userId: OTHER_ID, role: 'user', via: 'session' });
  });

  it.each([
    ['no session', null],
    ['a login-only session (before accounts)', { user: { login: 'Owner' } }],
    ['a disabled account', accountSession(DISABLED_ID, 'gone')],
    ['a revoked session', accountSession(OWNER_ID, 'Owner', { sv: 5 })],
  ])('throws Unauthorized for %s', async (_n, session) => {
    h.session = session;
    const { requireViewer } = await load();
    const { UnauthorizedError } = await import('./require-session');
    await expect(requireViewer()).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('the master key acts for the oldest admin', async () => {
    h.headers = { authorization: 'Bearer master' };
    const { requireViewer } = await load();
    expect(await requireViewer()).toEqual({ userId: OWNER_ID, role: 'admin', via: 'env-key' });
    expect(h.authCalls).toBe(0);
  });

  it('AUTH_MODE=none acts for the local admin and never loads the session', async () => {
    process.env.AUTH_MODE = 'none';
    const { requireViewer } = await load();
    expect(await requireViewer()).toEqual({ userId: OWNER_ID, role: 'admin', via: 'local' });
    expect(h.localAdmin).toHaveBeenCalled();
    expect(h.authCalls).toBe(0);
  });

  it('the test-user header is ignored unless QUIRE_TEST_AUTH=1', async () => {
    process.env.AUTH_MODE = 'none';
    h.headers = { 'quire-test-user': OTHER_ID };
    const { requireViewer } = await load();
    expect((await requireViewer()).userId).toBe(OWNER_ID);
  });

  it('with QUIRE_TEST_AUTH=1 a test picks the viewer by header or cookie', async () => {
    process.env.AUTH_MODE = 'none';
    process.env.QUIRE_TEST_AUTH = '1';
    h.headers = { 'quire-test-user': OTHER_ID };
    let { requireViewer } = await load();
    expect(await requireViewer()).toEqual({ userId: OTHER_ID, role: 'user', via: 'local' });
    h.headers = {};
    h.cookies = { 'quire-test-user': OTHER_ID };
    ({ requireViewer } = await load());
    expect((await requireViewer()).userId).toBe(OTHER_ID);
    expect(h.localAdmin).not.toHaveBeenCalled();
  });

  it('a test pick that is not a live account throws instead of acting for the admin', async () => {
    process.env.AUTH_MODE = 'none';
    process.env.QUIRE_TEST_AUTH = '1';
    h.headers = { 'quire-test-user': DISABLED_ID };
    const { requireViewer } = await load();
    await expect(requireViewer()).rejects.toThrow('Unauthorized');
  });

  it('the test-user header does nothing with auth on', async () => {
    process.env.QUIRE_TEST_AUTH = '1';
    h.headers = { 'quire-test-user': OTHER_ID };
    const { requireViewer } = await load();
    await expect(requireViewer()).rejects.toThrow('Unauthorized');
  });

  it('resolves nobody where the boot refusal applies (production with auth off)', async () => {
    process.env.AUTH_MODE = 'none';
    (process.env as Record<string, string>).NODE_ENV = 'production';
    const { currentViewer } = await load();
    expect(await currentViewer()).toBeNull();
    expect(h.localAdmin).not.toHaveBeenCalled();
  });
});
