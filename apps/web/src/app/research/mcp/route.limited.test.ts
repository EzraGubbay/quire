// @vitest-environment node
// Which scope the route serves for each key. The limited key must never get the full research scope.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const register = vi.fn();
vi.mock('mcp-handler', () => ({
  createMcpHandler: (init: (server: unknown) => void) => async () => {
    init({});
    return new Response('ok');
  },
}));
vi.mock('@/lib/mcp-research/server', () => ({ registerQuireResearchMcp: register }));

const { POST } = await import('./route');
const { LIMITED_RESEARCH_SCOPE, RESEARCH_SCOPE } = await import('@/lib/mcp/scope');
const scopeFor = async (key: string) => {
  register.mockClear();
  const headers = { authorization: `Bearer ${key}` };
  const res = await POST(new Request('http://x/research/mcp', { method: 'POST', headers }));
  return res.status === 200 ? register.mock.calls[0]?.[1] : res.status;
};

beforeEach(() => {
  vi.stubEnv('AUTH_MODE', 'github');
  vi.stubEnv('QUIRE_API_KEY', 'master');
  vi.stubEnv('QUIRE_RESEARCH_API_KEY', 'full');
  vi.stubEnv('QUIRE_RESEARCH_LIMITED_KEY', 'limited');
});
afterEach(() => vi.unstubAllEnvs());

it('serves each key its own scope', async () => {
  expect(await scopeFor('full')).toBe(RESEARCH_SCOPE);
  expect(await scopeFor('limited')).toBe(LIMITED_RESEARCH_SCOPE);
  expect(await scopeFor('master')).toBe(401);
});

it('serves the limited scope if both keys were ever set to the same value', async () => {
  vi.stubEnv('QUIRE_RESEARCH_API_KEY', 'limited');
  expect(await scopeFor('limited')).toBe(LIMITED_RESEARCH_SCOPE);
});

it('is closed when the limited key is unset', async () => {
  vi.stubEnv('QUIRE_RESEARCH_LIMITED_KEY', '');
  expect(await scopeFor('')).toBe(401);
  expect(await scopeFor('limited')).toBe(401);
});
