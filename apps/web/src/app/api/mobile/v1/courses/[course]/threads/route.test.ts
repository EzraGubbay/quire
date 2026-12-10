// @vitest-environment node
// GET /courses/{course}/threads: auth and the documentId filter (a malformed id is a 404, never a database error).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorEnvelope } from '@/lib/mobile/schema';

const course = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', slug: 'algo', name: 'Algo', kind: 'course' };
const DOC_ID = '33333333-3333-4333-8333-333333333333';
const thread = {
  id: '44444444-4444-4444-8444-444444444444',
  projectId: course.id,
  title: 'T',
  documentId: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

vi.mock('@/lib/mcp/courses', () => ({
  resolveCourse: vi.fn(async (ref: string) => (ref === course.slug ? course : undefined)),
}));
vi.mock('@/lib/mobile/auth', () => ({
  authenticate: vi.fn(async (r: Request) =>
    r.headers.get('authorization') === 'Bearer dev-token' ? { tokenId: 'tok-1', deviceName: 'Phone' } : null,
  ),
}));
vi.mock('@/lib/chat', () => ({
  listThreads: vi.fn(async () => [thread]),
  createThread: vi.fn(),
}));

const { GET } = await import('./route');
const { listThreads } = await import('@/lib/chat');

const call = (query = '', headers: Record<string, string> = { authorization: 'Bearer dev-token' }) =>
  GET(new Request(`http://localhost/x${query}`, { headers }), {
    params: Promise.resolve({ course: course.slug }),
  });

const filter = (v: string) => `?documentId=${encodeURIComponent(v)}`;

async function expectNotFound(res: Response) {
  expect(res.status).toBe(404);
  const e = ErrorEnvelope.parse(await res.json()).error;
  expect(e).toMatchObject({ code: 'not_found', message: 'Document not found' });
}

beforeEach(() => vi.clearAllMocks());

describe('GET /courses/{course}/threads', () => {
  it('401 without a token, listing nothing', async () => {
    expect((await call('', {})).status).toBe(401);
    expect(listThreads).not.toHaveBeenCalled();
  });

  it('404 for a malformed documentId without querying', async () => {
    await expectNotFound(await call(filter('abc')));
    expect(listThreads).not.toHaveBeenCalled();
  });

  it('404 for a near-uuid documentId', async () => {
    await expectNotFound(await call(filter('33333333-3333-4333-8333-33333333333')));
    expect(listThreads).not.toHaveBeenCalled();
  });

  it('200 and passes a valid documentId through', async () => {
    expect((await call(filter(DOC_ID))).status).toBe(200);
    expect(listThreads).toHaveBeenCalledWith(course.id, DOC_ID);
  });

  it('accepts an uppercase uuid', async () => {
    const up = DOC_ID.toUpperCase();
    expect((await call(filter(up))).status).toBe(200);
    expect(listThreads).toHaveBeenCalledWith(course.id, up);
  });

  it('lists all threads without a documentId', async () => {
    expect((await call()).status).toBe(200);
    expect(listThreads).toHaveBeenCalledWith(course.id, null);
  });

  it('treats an empty documentId as no filter, as before', async () => {
    expect((await call('?documentId=')).status).toBe(200);
    expect(listThreads).toHaveBeenCalledWith(course.id, '');
  });
});
