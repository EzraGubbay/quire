// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ session: null as unknown, authCalls: 0 }));
vi.mock('@/auth', () => ({
  auth: async () => {
    h.authCalls += 1;
    return h.session;
  },
}));

vi.mock('@/lib/users', async () => (await import('@/lib/testing/accounts')).usersModuleDouble);

import { accountSession, DISABLED_ID, OTHER_ID, OWNER_ID } from '@/lib/testing/accounts';
import { assertRouteCaller } from './assert-caller';

const ENV = [
  'AUTH_MODE',
  'AUTH_GITHUB_ID',
  'AUTH_GITHUB_SECRET',
  'QUIRE_API_KEY',
  'QUIRE_RESEARCH_API_KEY',
  'QUIRE_RESEARCH_LIMITED_KEY',
  'ALLOWED_GITHUB_LOGIN',
];
const call = (path: string, cap: 'user' | 'research-mcp', authorization?: string) =>
  assertRouteCaller(
    new Request(`http://x${path}`, {
      method: 'POST',
      headers: authorization ? { authorization } : {},
    }),
    cap,
  );

beforeEach(() => {
  h.session = null;
  h.authCalls = 0;
  process.env.AUTH_MODE = 'github';
  process.env.AUTH_GITHUB_ID = 'id';
  process.env.AUTH_GITHUB_SECRET = 'secret';
  process.env.QUIRE_API_KEY = 'master';
  process.env.QUIRE_RESEARCH_API_KEY = 'qk_r';
  process.env.ALLOWED_GITHUB_LOGIN = 'owner';
});
afterEach(() => {
  for (const k of ENV) delete process.env[k];
});

describe('assertRouteCaller', () => {
  it('AUTH_MODE=none is open and never loads the session', async () => {
    process.env.AUTH_MODE = 'none';
    expect(await call('/api/projects/x/runs', 'user')).toBeNull();
    expect(h.authCalls).toBe(0);
  });
  it('AUTH_MODE unset defaults to none', async () => {
    delete process.env.AUTH_MODE;
    expect(await call('/api/projects/x/runs', 'user')).toBeNull();
  });
  it('master key passes on a route', async () => {
    expect(await call('/api/projects/x/runs', 'user', 'Bearer master')).toBeNull();
    expect(h.authCalls).toBe(0);
  });
  it('a live account session passes, whatever its login', async () => {
    h.session = accountSession(OWNER_ID, 'Owner');
    expect(await call('/api/lemida/state', 'user')).toBeNull();
    h.session = accountSession(OTHER_ID, 'eve');
    expect(await call('/api/lemida/state', 'user')).toBeNull();
  });
  it('a disabled account or a revoked session gets 401', async () => {
    h.session = accountSession(DISABLED_ID, 'gone');
    expect((await call('/api/lemida/state', 'user'))?.status).toBe(401);
    h.session = accountSession(OWNER_ID, 'Owner', { sv: 1 });
    expect((await call('/api/lemida/state', 'user'))?.status).toBe(401);
  });
  it('a login-only session (before accounts) gets a text/plain 401', async () => {
    h.session = { user: { login: 'owner' } };
    const res = await call('/api/lemida/state', 'user');
    expect(res?.status).toBe(401);
    expect(await res?.text()).toBe('Unauthorized');
    expect(res?.headers.get('content-type')).toContain('text/plain');
  });
  it('no credentials gets 401', async () => {
    expect((await call('/api/projects/x/runs', 'user'))?.status).toBe(401);
  });
  it('the research key does not open a user route', async () => {
    expect((await call('/api/lemida/state', 'user', 'Bearer qk_r'))?.status).toBe(401);
  });
  it('unconfigured login gets 401', async () => {
    delete process.env.AUTH_GITHUB_ID;
    h.session = accountSession(OWNER_ID, 'owner');
    expect((await call('/api/projects/x/runs', 'user'))?.status).toBe(401);
    expect(h.authCalls).toBe(0);
  });
  it('research-mcp: the research key passes, the master key and a session do not', async () => {
    expect(await call('/research/mcp', 'research-mcp', 'Bearer qk_r')).toBeNull();
    expect((await call('/research/mcp', 'research-mcp', 'Bearer master'))?.status).toBe(401);
    h.session = accountSession(OWNER_ID, 'owner');
    expect((await call('/research/mcp', 'research-mcp'))?.status).toBe(401);
    expect(h.authCalls).toBe(0);
  });
  it('the limited research key opens the research MCP and nothing else', async () => {
    expect((await call('/research/mcp', 'research-mcp', 'Bearer qk_rl'))?.status).toBe(401);
    process.env.QUIRE_RESEARCH_LIMITED_KEY = 'qk_rl';
    expect(await call('/research/mcp', 'research-mcp', 'Bearer qk_rl')).toBeNull();
    expect((await call('/mcp', 'user', 'Bearer qk_rl'))?.status).toBe(401);
  });
  it('AUTH_MODE=GitHub is enforced (only exactly none is open)', async () => {
    process.env.AUTH_MODE = 'GitHub';
    expect((await call('/api/projects/x/runs', 'user'))?.status).toBe(401);
  });
});
