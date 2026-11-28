// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const heartbeatCommand = vi.hoisted(() => vi.fn());
vi.mock('@/lib/lemida/commands', () => ({ heartbeatCommand }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/lemida/state', () => ({ saveLemidaState: vi.fn(async () => ({})) }));

const { POST } = await import('./route');
const ID = '2b1c3f5e-6a7d-4e8f-9a0b-1c2d3e4f5a6b';
const call = (id = ID, headers: Record<string, string> = {}) =>
  POST(new Request('http://x/api/lemida/commands/x/heartbeat', { method: 'POST', headers }), {
    params: Promise.resolve({ id }),
  });

describe('POST heartbeat validation', () => {
  it('rejects a non-uuid id with 400 instead of hitting Postgres', async () => {
    const res = await call('not-a-uuid');
    expect(res.status).toBe(400);
    expect(heartbeatCommand).not.toHaveBeenCalled();
  });
});

describe('POST heartbeat', () => {
  it('returns active from heartbeatCommand', async () => {
    heartbeatCommand.mockResolvedValueOnce(true);
    expect(await (await call()).json()).toEqual({ ok: true, active: true });
    expect(heartbeatCommand).toHaveBeenCalledWith(ID);
    heartbeatCommand.mockResolvedValueOnce(false);
    expect(await (await call()).json()).toEqual({ ok: true, active: false });
  });
});

describe('POST heartbeat caller check', () => {
  afterEach(() => {
    for (const k of ['AUTH_MODE', 'AUTH_GITHUB_ID', 'AUTH_GITHUB_SECRET', 'QUIRE_API_KEY'])
      delete process.env[k];
    heartbeatCommand.mockReset();
  });
  const githubMode = () => {
    heartbeatCommand.mockClear();
    process.env.AUTH_MODE = 'github';
    process.env.AUTH_GITHUB_ID = 'id';
    process.env.AUTH_GITHUB_SECRET = 'secret';
    process.env.QUIRE_API_KEY = 'master';
  };

  it('github mode without credentials -> 401 and no lease touched', async () => {
    githubMode();
    expect((await call()).status).toBe(401);
    expect(heartbeatCommand).not.toHaveBeenCalled();
  });

  it('github mode with the master key -> 200', async () => {
    githubMode();
    heartbeatCommand.mockResolvedValueOnce(true);
    const res = await call(ID, { authorization: 'Bearer master' });
    expect(res.status).toBe(200);
    expect(heartbeatCommand).toHaveBeenCalledWith(ID);
  });
});
