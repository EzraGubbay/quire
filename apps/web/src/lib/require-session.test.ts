import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  mode: 'github' as 'none' | 'github',
  session: null as unknown,
  authz: null as string | null,
  headersCalled: 0,
}));

vi.mock('@/auth', () => ({
  auth: async () => h.session,
}));
vi.mock('@/lib/users', async () => (await import('@/lib/testing/accounts')).usersModuleDouble);
vi.mock('next/headers', () => ({
  headers: async () => {
    h.headersCalled++;
    return new Headers(h.authz ? { authorization: h.authz } : {});
  },
}));

import { accountSession, DISABLED_ID, OTHER_ID, OWNER_ID } from '@/lib/testing/accounts';

async function load() {
  vi.resetModules();
  return import('./require-session');
}

describe('requireSession', () => {
  afterEach(() => {
    delete process.env.AUTH_MODE;
  });

  beforeEach(() => {
    h.mode = 'github';
    process.env.AUTH_MODE = 'github';
    h.session = null;
    h.authz = null;
    h.headersCalled = 0;
    process.env.ALLOWED_GITHUB_LOGIN = 'Ezra';
    process.env.QUIRE_API_KEY = 'key';
  });

  it('AUTH_MODE none returns local without reading headers', async () => {
    process.env.AUTH_MODE = 'none';
    const { requireSession } = await load();
    await expect(requireSession()).resolves.toBe('local');
    expect(h.headersCalled).toBe(0);
  });
  it('allows a live account and returns its login', async () => {
    h.session = accountSession(OWNER_ID, 'Owner');
    const { requireSession } = await load();
    await expect(requireSession()).resolves.toBe('Owner');
  });
  it('allows any live account, not only the configured login', async () => {
    h.session = accountSession(OTHER_ID, 'mallory');
    const { requireSession } = await load();
    await expect(requireSession()).resolves.toBe('mallory');
  });
  it('rejects a login-only session from before accounts, even for the configured login', async () => {
    h.session = { user: { login: process.env.ALLOWED_GITHUB_LOGIN } };
    const { requireSession, UnauthorizedError } = await load();
    await expect(requireSession()).rejects.toBeInstanceOf(UnauthorizedError);
  });
  it('rejects a disabled account and a revoked session', async () => {
    const { requireSession, UnauthorizedError } = await load();
    h.session = accountSession(DISABLED_ID, 'gone');
    await expect(requireSession()).rejects.toBeInstanceOf(UnauthorizedError);
    h.session = accountSession(OWNER_ID, 'Owner', { sv: 1 });
    await expect(requireSession()).rejects.toBeInstanceOf(UnauthorizedError);
  });
  it('rejects no session', async () => {
    const { requireSession, UnauthorizedError } = await load();
    await expect(requireSession()).rejects.toBeInstanceOf(UnauthorizedError);
  });
  it('accepts a valid API key bearer', async () => {
    h.authz = 'Bearer key';
    const { requireSession } = await load();
    await expect(requireSession()).resolves.toBe('api-key');
  });
  it('rejects a wrong bearer', async () => {
    h.authz = 'Bearer nope';
    const { requireSession, UnauthorizedError } = await load();
    await expect(requireSession()).rejects.toBeInstanceOf(UnauthorizedError);
  });
  it('never lets an empty or unset key match', async () => {
    h.authz = 'Bearer ';
    const { requireSession, UnauthorizedError } = await load();
    process.env.QUIRE_API_KEY = '';
    await expect(requireSession()).rejects.toBeInstanceOf(UnauthorizedError);
    delete process.env.QUIRE_API_KEY;
    await expect(requireSession()).rejects.toBeInstanceOf(UnauthorizedError);
  });
});
