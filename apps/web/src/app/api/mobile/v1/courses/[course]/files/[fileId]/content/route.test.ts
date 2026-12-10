// @vitest-environment node
// GET /courses/:course/files/:fileId/content: a deliberate not-found keeps its 404, an unexpected error never leaks.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserFacingError } from '@/lib/user-error';

const resolveFile = vi.hoisted(() => vi.fn());
vi.mock('@/lib/mcp/courses', () => ({ resolveFile }));
vi.mock('@/lib/mobile/auth', () => ({
  authenticate: vi.fn(async () => ({
    login: 'local',
    tokenId: 't',
    deviceName: 'Phone',
    createdAt: new Date(),
  })),
}));

const { GET } = await import('./route');
const ctx = { params: Promise.resolve({ course: 'c', fileId: 'f' }) };
const req = () => new Request('http://localhost/x', { headers: { authorization: 'Bearer t' } });

beforeEach(() => vi.clearAllMocks());

describe('GET content resolve errors', () => {
  it('answers 404 not_found with the deliberate message', async () => {
    resolveFile.mockRejectedValue(new UserFacingError('This file has no PDF.'));
    const res = await GET(req(), ctx);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: { code: 'not_found', message: 'This file has no PDF.', retryable: false },
    });
  });

  it('answers 500 internal and logs, without leaking an unexpected error message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    resolveFile.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432'));
    const res = await GET(req(), ctx);
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(text).not.toContain('ECONNREFUSED');
    expect(JSON.parse(text).error.code).toBe('internal');
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
