// @vitest-environment node
// POST /courses/{course}/files/{fileId}/thread: auth, course and file resolution, and 200 vs 201.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Thread } from '@/lib/mobile/schema';

const course = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', slug: 'algo', name: 'Algo', kind: 'course' };
const research = { id: '11111111-1111-4111-8111-111111111111', slug: 'kairos', name: 'K', kind: 'research' };
const FILE_ID = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-01-01T00:00:00.000Z');
const thread = {
  id: '33333333-3333-4333-8333-333333333333',
  projectId: course.id,
  title: 'New chat',
  documentId: FILE_ID,
  createdAt: NOW,
  updatedAt: NOW,
};

const resolveCourse = vi.fn(async (ref: string) => [course, research].find((p) => p.slug === ref));
vi.mock('@/lib/mcp/courses', () => ({ resolveCourse }));
vi.mock('@/lib/mobile/auth', () => ({
  authenticate: vi.fn(async (r: Request) =>
    r.headers.get('authorization') === 'Bearer dev-token' ? { tokenId: 'tok-1', deviceName: 'Phone' } : null,
  ),
}));
const getOrCreate = vi.fn(
  async (_db: unknown, _scope: unknown): Promise<unknown> => ({
    thread,
    created: true,
  }),
);
vi.mock('@/core/chat/document-thread', () => ({ getOrCreateDocumentThread: getOrCreate }));

const { POST } = await import('./route');

const AUTH = { authorization: 'Bearer dev-token' };
const call = (ref = course.slug, headers: Record<string, string> = AUTH, body?: string) =>
  POST(new Request('http://localhost/x', { method: 'POST', headers, ...(body ? { body } : {}) }), {
    params: Promise.resolve({ course: ref, fileId: FILE_ID }),
  });

beforeEach(() => vi.clearAllMocks());

describe('POST /courses/{course}/files/{fileId}/thread', () => {
  it('401 without a token, and never reaches core', async () => {
    const res = await call(course.slug, {});
    expect(res.status).toBe(401);
    expect(getOrCreate).not.toHaveBeenCalled();
  });

  it('404 for an unknown course and for a research project', async () => {
    for (const ref of ['nope', research.slug]) {
      const res = await call(ref);
      expect(res.status).toBe(404);
      expect((await res.json()).error).toMatchObject({ code: 'not_found', message: 'Course not found' });
    }
    expect(getOrCreate).not.toHaveBeenCalled();
  });

  it('404 when core finds no such file in the course', async () => {
    getOrCreate.mockResolvedValueOnce(null);
    const res = await call();
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatchObject({ code: 'not_found', message: 'File not found' });
  });

  it('201 when a row was inserted, with a Thread body', async () => {
    const res = await call();
    expect(res.status).toBe(201);
    const body = Thread.parse(await res.json());
    expect(body).toMatchObject({ id: thread.id, courseSlug: 'algo', documentId: FILE_ID });
  });

  it('200 when the thread already existed', async () => {
    getOrCreate.mockResolvedValueOnce({ thread, created: false });
    const res = await call();
    expect(res.status).toBe(200);
    Thread.parse(await res.json());
  });

  it('passes the project and file ids to core and ignores any body', async () => {
    const res = await call(course.slug, { ...AUTH, 'content-type': 'application/json' }, '{not json');
    expect(res.status).toBe(201);
    expect(getOrCreate.mock.calls[0]?.[1]).toEqual({ projectId: course.id, documentId: FILE_ID });
  });
});
