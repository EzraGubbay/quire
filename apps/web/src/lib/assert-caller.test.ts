// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ session: null as unknown, authCalls: 0 }));
vi.mock('@/auth', () => ({
  auth: async () => {
    h.authCalls += 1;
    return h.session;
  },
}));

import { assertRouteCaller } from './assert-caller';

const ENV = [
  'AUTH_MODE',
  'AUTH_GITHUB_ID',
  'AUTH_GITHUB_SECRET',
  'QUIRE_API_KEY',
  'QUIRE_RESEARCH_API_KEY',
  'ALLOWED_GITHUB_LOGIN',
];
const call = (path: string, cap: 'owner' | 'research-mcp', authorization?: string) =>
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
    expect(await call('/api/projects/x/runs', 'owner')).toBeNull();
    expect(h.authCalls).toBe(0);
  });
  it('AUTH_MODE unset defaults to none', async () => {
    delete process.env.AUTH_MODE;
    expect(await call('/api/projects/x/runs', 'owner')).toBeNull();
  });
  it('master key passes on a route', async () => {
    expect(await call('/api/projects/x/runs', 'owner', 'Bearer master')).toBeNull();
    expect(h.authCalls).toBe(0);
  });
  it('allowed session passes', async () => {
    h.session = { user: { login: 'Owner' } };
    expect(await call('/api/lemida/state', 'owner')).toBeNull();
  });
  it('another login gets a text/plain 401', async () => {
    h.session = { user: { login: 'eve' } };
    const res = await call('/api/lemida/state', 'owner');
    expect(res?.status).toBe(401);
    expect(await res?.text()).toBe('Unauthorized');
    expect(res?.headers.get('content-type')).toContain('text/plain');
  });
  it('no credentials gets 401', async () => {
    expect((await call('/api/projects/x/runs', 'owner'))?.status).toBe(401);
  });
  it('the research key does not open an owner route', async () => {
    expect((await call('/api/lemida/state', 'owner', 'Bearer qk_r'))?.status).toBe(401);
  });
  it('unconfigured login gets 401', async () => {
    delete process.env.AUTH_GITHUB_ID;
    h.session = { user: { login: 'owner' } };
    expect((await call('/api/projects/x/runs', 'owner'))?.status).toBe(401);
    expect(h.authCalls).toBe(0);
  });
  it('research-mcp: the research key passes, the master key and a session do not', async () => {
    expect(await call('/research/mcp', 'research-mcp', 'Bearer qk_r')).toBeNull();
    expect((await call('/research/mcp', 'research-mcp', 'Bearer master'))?.status).toBe(401);
    h.session = { user: { login: 'owner' } };
    expect((await call('/research/mcp', 'research-mcp'))?.status).toBe(401);
    expect(h.authCalls).toBe(0);
  });
  it('AUTH_MODE=GitHub is enforced (only exactly none is open)', async () => {
    process.env.AUTH_MODE = 'GitHub';
    expect((await call('/api/projects/x/runs', 'owner'))?.status).toBe(401);
  });
});
