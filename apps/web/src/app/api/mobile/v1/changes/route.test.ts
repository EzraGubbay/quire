// @vitest-environment node
// GET /changes: auth, query validation and the wire mapping of the feed reader.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChangesPage, ErrorEnvelope } from '@/lib/mobile/schema';

vi.mock('@/lib/mobile/auth', () => ({
  authenticate: vi.fn(async (r: Request) =>
    r.headers.get('authorization') === 'Bearer dev-token' ? { tokenId: 'tok-1', deviceName: 'Phone' } : null,
  ),
}));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('@/core/changes/feed', async (orig) => ({
  ...(await orig<typeof import('@/core/changes/feed')>()),
  readChanges: vi.fn(),
}));

const { GET } = await import('./route');
const { readChanges } = await import('@/core/changes/feed');
const read = vi.mocked(readChanges);

const call = (query = '', headers: Record<string, string> = { authorization: 'Bearer dev-token' }) =>
  GET(new Request(`http://localhost/api/mobile/v1/changes${query}`, { headers }));

beforeEach(() => {
  read.mockReset();
  read.mockResolvedValue({ changes: [], next: '5.9', reset: true, hasMore: false });
});

describe('GET /changes', () => {
  it('answers 401 without a token and does not read', async () => {
    const res = await call('', {});
    expect(res.status).toBe(401);
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['?limit=0', '?limit=1001', '?limit=x', '?limit=1.5', '?since=abc', '?since=1', '?since=1.-2'])(
    '400 invalid_request for %s',
    async (q) => {
      const res = await call(q);
      expect(res.status).toBe(400);
      expect(ErrorEnvelope.parse(await res.json()).error.code).toBe('invalid_request');
      expect(read).not.toHaveBeenCalled();
    },
  );

  it('defaults the limit to 200 and treats a missing or empty since as none', async () => {
    await call();
    expect(read).toHaveBeenLastCalledWith({}, { since: undefined, limit: 200 });
    await call('?since=');
    expect(read).toHaveBeenLastCalledWith({}, { since: undefined, limit: 200 });
  });

  it('passes the parsed cursor and limit through', async () => {
    await call('?since=5.9&limit=1000');
    expect(read).toHaveBeenLastCalledWith({}, { since: { epoch: 5, id: 9 }, limit: 1000 });
  });

  it('maps rows to the wire shape, dropping seq', async () => {
    read.mockResolvedValue({
      changes: [
        {
          seq: 10,
          entity: 'file',
          entityId: 'f1',
          courseId: 'c1',
          courseSlug: 'algo',
          op: 'upsert',
          changedAt: new Date('2026-11-03T10:00:00Z'),
        },
      ],
      next: '5.10',
      reset: false,
      hasMore: true,
    });
    const res = await call('?since=5.9');
    expect(res.status).toBe(200);
    const body = ChangesPage.parse(await res.json());
    expect(body).toEqual({
      changes: [
        {
          entity: 'file',
          id: 'f1',
          op: 'upsert',
          courseId: 'c1',
          courseSlug: 'algo',
          changedAt: '2026-11-03T10:00:00.000Z',
        },
      ],
      next: '5.10',
      reset: false,
      hasMore: true,
    });
  });
});
