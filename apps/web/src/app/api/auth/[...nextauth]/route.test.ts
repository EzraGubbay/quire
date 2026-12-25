// @vitest-environment node
import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  response: () => new Response(''),
}));

vi.mock('@/auth', () => ({
  handlers: { GET: async () => h.response(), POST: async () => new Response('posted') },
}));

import { GET, POST } from './route';

const get = (path: string) => GET(new NextRequest(`http://localhost:3000${path}`));
const page = (status = 200) => {
  const headers = new Headers({ 'content-type': 'text/html', 'content-length': '33' });
  headers.append('set-cookie', 'a=1');
  headers.append('set-cookie', 'b=2');
  return new Response('<html><body><p>x</p></body></html>', { status, headers });
};

describe('auth route', () => {
  it('adds a privacy link to the sign-in page and keeps its cookies', async () => {
    h.response = () => page();
    const res = await get('/api/auth/signin?callbackUrl=%2F');
    const html = await res.text();
    expect(html).toContain('<a href="/privacy"');
    expect(html.indexOf('/privacy')).toBeLessThan(html.indexOf('</body>'));
    expect(res.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(res.headers.get('content-length')).toBeNull();
  });

  it.each(['/api/auth/signout', '/api/auth/session', '/api/auth/signin/github'])(
    'leaves %s alone',
    async (path) => {
      h.response = () => page();
      expect(await (await get(path)).text()).not.toContain('/privacy');
    },
  );

  it('leaves a redirect or non-HTML answer alone', async () => {
    const redirect = new Response(null, { status: 302, headers: { location: '/x' } });
    h.response = () => redirect;
    expect(await get('/api/auth/signin')).toBe(redirect);
  });

  it('passes POST through', async () => {
    const res = await POST(new NextRequest('http://localhost:3000/api/auth/signout', { method: 'POST' }));
    expect(await res.text()).toBe('posted');
  });
});
