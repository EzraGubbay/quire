// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/mobile/auth', () => ({ exchangePairingCode: vi.fn(async () => null) }));

async function freshPost() {
  vi.resetModules();
  return (await import('./route')).POST;
}

function call(post: (r: Request) => Promise<Response>, headers: Record<string, string> = {}) {
  return post(
    new Request('http://x/api/mobile/v1/auth/pair', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ code: 'ABCD2345', deviceName: 'Phone' }),
    }),
  );
}

async function code(res: Response) {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

describe('POST /auth/pair rate limiting', () => {
  beforeEach(() => vi.unstubAllEnvs());
  afterEach(() => vi.unstubAllEnvs());

  it('cannot be escaped by rotating x-forwarded-for behind the trusted proxy', async () => {
    vi.stubEnv('QUIRE_TRUSTED_PROXY', 'cloudflare');
    const post = await freshPost();
    for (let i = 0; i < 5; i++) {
      const res = await call(post, {
        'cf-connecting-ip': '203.0.113.7',
        'x-forwarded-for': `198.51.100.${i}`,
      });
      expect(res.status).toBe(400);
    }
    const res = await call(post, { 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.99' });
    expect(res.status).toBe(429);
    expect(await code(res)).toBe('rate_limited');
  });

  it('cannot be escaped by rotating cf-connecting-ip when the proxy is not trusted', async () => {
    const post = await freshPost();
    for (let i = 0; i < 5; i++) {
      expect((await call(post, { 'cf-connecting-ip': `203.0.113.${i}` })).status).toBe(400);
    }
    expect((await call(post, { 'cf-connecting-ip': '203.0.113.200' })).status).toBe(429);
  });

  it('limits one real client without affecting another', async () => {
    vi.stubEnv('QUIRE_TRUSTED_PROXY', 'cloudflare');
    const post = await freshPost();
    for (let i = 0; i < 5; i++) await call(post, { 'cf-connecting-ip': '203.0.113.1' });
    expect((await call(post, { 'cf-connecting-ip': '203.0.113.1' })).status).toBe(429);
    const other = await call(post, { 'cf-connecting-ip': '203.0.113.2' });
    expect(other.status).toBe(400);
    expect(await code(other)).toBe('invalid_request');
  });

  it('applies the global ceiling across distinct clients', async () => {
    vi.stubEnv('QUIRE_TRUSTED_PROXY', 'cloudflare');
    const post = await freshPost();
    for (let i = 0; i < 50; i++) {
      expect((await call(post, { 'cf-connecting-ip': `203.0.113.${i}` })).status).toBe(400);
    }
    expect((await call(post, { 'cf-connecting-ip': '198.51.100.1' })).status).toBe(429);
  });
});
