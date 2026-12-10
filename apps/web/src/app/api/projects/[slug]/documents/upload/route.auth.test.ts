// @vitest-environment node
// This route is excluded from the proxy matcher (the proxy would buffer the whole body), so the handler's own
// assertRouteCaller is the only gate: it must answer 401 before reading the body or touching any data.
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ createDeckDocument: vi.fn(), getProjectBySlug: vi.fn() }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}) }));
vi.mock('@/lib/documents', () => ({ createDeckDocument: h.createDeckDocument }));
vi.mock('@/lib/projects', () => ({ getProjectBySlug: h.getProjectBySlug, projectBase: () => '/c/algo' }));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('@/auth', () => ({ auth: async () => null }));

const { POST } = await import('./route');

afterEach(() => {
  for (const k of ['AUTH_MODE', 'AUTH_GITHUB_ID', 'AUTH_GITHUB_SECRET', 'ALLOWED_GITHUB_LOGIN']) {
    delete process.env[k];
  }
});

describe('POST /api/projects/:slug/documents/upload without the proxy', () => {
  it('github mode without a session -> 401 before the body is read', async () => {
    process.env.AUTH_MODE = 'github';
    process.env.AUTH_GITHUB_ID = 'id';
    process.env.AUTH_GITHUB_SECRET = 'secret';
    process.env.ALLOWED_GITHUB_LOGIN = 'owner';
    const req = new Request('http://x/upload', {
      method: 'POST',
      body: new Uint8Array([1, 2, 3]),
      headers: { 'content-type': 'application/octet-stream', 'x-upload-name': 'deck.pdf' },
    });
    const res = await POST(req, { params: Promise.resolve({ slug: 'algo' }) });
    expect(res.status).toBe(401);
    expect(req.bodyUsed).toBe(false);
    expect(h.getProjectBySlug).not.toHaveBeenCalled();
    expect(h.createDeckDocument).not.toHaveBeenCalled();
  });
});
