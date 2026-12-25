// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ session: null as unknown }));
const inner = vi.fn(async () => new Response('mcp-ok'));
vi.mock('mcp-handler', () => ({ createMcpHandler: () => inner }));
vi.mock('@/lib/mcp/server', () => ({ registerQuireMcp: vi.fn() }));
vi.mock('@/auth', () => ({ auth: async () => h.session }));
vi.mock('@/lib/users', async () => (await import('@/lib/testing/accounts')).usersModuleDouble);

import { accountSession, DISABLED_ID, OWNER_ID } from '@/lib/testing/accounts';

const { POST, GET, DELETE } = await import('./route');
const call = (auth?: string) =>
  POST(
    new Request('http://x/mcp', {
      method: 'POST',
      headers: auth === undefined ? {} : { authorization: auth },
    }),
  );

const ENV = [
  'AUTH_MODE',
  'AUTH_GITHUB_ID',
  'AUTH_GITHUB_SECRET',
  'QUIRE_API_KEY',
  'QUIRE_RESEARCH_API_KEY',
  'ALLOWED_GITHUB_LOGIN',
];

beforeEach(() => {
  vi.clearAllMocks();
  h.session = null;
  process.env.AUTH_MODE = 'github';
  process.env.AUTH_GITHUB_ID = 'id';
  process.env.AUTH_GITHUB_SECRET = 'secret';
  process.env.QUIRE_API_KEY = 'master';
  process.env.QUIRE_RESEARCH_API_KEY = 'qk_r_research';
  process.env.ALLOWED_GITHUB_LOGIN = 'owner';
});
afterEach(() => {
  for (const k of ENV) delete process.env[k];
});

describe('/mcp route guard', () => {
  it('exports GET, POST and DELETE as one guarded function', () => {
    expect(GET).toBe(POST);
    expect(DELETE).toBe(POST);
  });
  it('github mode: no credentials -> 401 at the handler', async () => {
    expect((await call()).status).toBe(401);
    expect(inner).not.toHaveBeenCalled();
  });
  it('github mode: the master key reaches the handler', async () => {
    expect((await call('Bearer master')).status).toBe(200);
    expect(inner).toHaveBeenCalledTimes(1);
  });
  it('github mode: the research key is rejected', async () => {
    expect((await call('Bearer qk_r_research')).status).toBe(401);
    expect(inner).not.toHaveBeenCalled();
  });
  it('github mode: a live account session reaches the handler', async () => {
    h.session = accountSession(OWNER_ID, 'Owner');
    expect((await call()).status).toBe(200);
    expect(inner).toHaveBeenCalledTimes(1);
  });
  it('github mode: a disabled account -> 401', async () => {
    h.session = accountSession(DISABLED_ID, 'eve');
    expect((await call()).status).toBe(401);
    expect(inner).not.toHaveBeenCalled();
  });
  it('github mode: a login-only session (before accounts) -> 401', async () => {
    h.session = { user: { login: 'Owner' } };
    expect((await call()).status).toBe(401);
    expect(inner).not.toHaveBeenCalled();
  });
  it('AUTH_MODE=none is open', async () => {
    process.env.AUTH_MODE = 'none';
    expect((await call()).status).toBe(200);
  });
});
