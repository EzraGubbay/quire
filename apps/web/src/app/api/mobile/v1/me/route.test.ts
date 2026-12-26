// @vitest-environment node
// GET /me: auth, shape, and that advertised upload limits equal the enforced ones.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_MARKDOWN_UPLOAD_BYTES, MAX_UPLOAD_BYTES, UPLOAD_LIMITS } from '@/core/intake/limits';
import { API_VERSION, Me } from '@/lib/mobile/schema';
import {
  MAX_MARKDOWN_UPLOAD_BYTES as ENFORCED_MD,
  MAX_UPLOAD_BYTES as ENFORCED_PDF,
} from '@/lib/upload-limits';

const NOW = new Date('2026-01-01T00:00:00.000Z');
vi.mock('@/lib/mobile/auth', () => ({
  authenticate: vi.fn(async (r: Request) =>
    r.headers.get('authorization') === 'Bearer dev-token'
      ? {
          login: 'local',
          userId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
          displayName: null,
          tokenId: 'tok-1',
          deviceName: 'Phone',
          createdAt: NOW,
        }
      : null,
  ),
}));

const { GET } = await import('./route');

beforeEach(() => vi.clearAllMocks());

describe('GET /me', () => {
  it('401 without a token', async () => {
    const res = await GET(new Request('http://localhost/x'));
    expect(res.status).toBe(401);
  });

  it('200 parses with Me and reports the canonical limits', async () => {
    const res = await GET(
      new Request('http://localhost/x', { headers: { authorization: 'Bearer dev-token' } }),
    );
    expect(res.status).toBe(200);
    const body = Me.parse(await res.json());
    expect(body.apiVersion).toBe(API_VERSION);
    expect(body).toMatchObject({
      login: 'local',
      userId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
      displayName: null,
    });
    expect(body.limits).toEqual({
      uploadPdfMaxBytes: UPLOAD_LIMITS.pdfMaxBytes,
      uploadMarkdownMaxBytes: UPLOAD_LIMITS.markdownMaxBytes,
    });
  });

  it('advertised caps equal the caps the upload path enforces', () => {
    expect(UPLOAD_LIMITS.pdfMaxBytes).toBe(MAX_UPLOAD_BYTES);
    expect(UPLOAD_LIMITS.pdfMaxBytes).toBe(ENFORCED_PDF);
    expect(UPLOAD_LIMITS.markdownMaxBytes).toBe(MAX_MARKDOWN_UPLOAD_BYTES);
    expect(UPLOAD_LIMITS.markdownMaxBytes).toBe(ENFORCED_MD);
  });
});
