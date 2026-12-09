// @vitest-environment node
// DELETE /courses/{course}/threads/{threadId}: auth, course resolution, malformed id and not-found handling.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorEnvelope } from '@/lib/mobile/schema';

const course = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', slug: 'algo', name: 'Algo', kind: 'course' };
const THREAD_ID = '33333333-3333-4333-8333-333333333333';

vi.mock('@/lib/mcp/courses', () => ({
  resolveCourse: vi.fn(async (ref: string) => (ref === course.slug ? course : undefined)),
}));
vi.mock('@/lib/mobile/auth', () => ({
  authenticate: vi.fn(async (r: Request) =>
    r.headers.get('authorization') === 'Bearer dev-token' ? { tokenId: 'tok-1', deviceName: 'Phone' } : null,
  ),
}));
vi.mock('@/lib/chat', () => ({
  getThread: vi.fn(async (): Promise<unknown> => ({ id: THREAD_ID, projectId: course.id })),
  deleteThread: vi.fn(async () => undefined),
}));

const { DELETE } = await import('./route');
const { getThread, deleteThread } = await import('@/lib/chat');

const call = (
  threadId: string,
  ref = course.slug,
  headers: Record<string, string> = { authorization: 'Bearer dev-token' },
) =>
  DELETE(new Request('http://localhost/x', { method: 'DELETE', headers }), {
    params: Promise.resolve({ course: ref, threadId }),
  });

async function expectNotFound(res: Response, message: string) {
  expect(res.status).toBe(404);
  const e = ErrorEnvelope.parse(await res.json()).error;
  expect(e).toMatchObject({ code: 'not_found', message });
}

beforeEach(() => vi.clearAllMocks());

describe('DELETE /courses/{course}/threads/{threadId}', () => {
  it('401 without a token, touching nothing', async () => {
    expect((await call(THREAD_ID, course.slug, {})).status).toBe(401);
    expect(getThread).not.toHaveBeenCalled();
    expect(deleteThread).not.toHaveBeenCalled();
  });

  it('404 for an unknown course', async () => {
    await expectNotFound(await call(THREAD_ID, 'nope'), 'Course not found');
    expect(getThread).not.toHaveBeenCalled();
  });

  it('404 for a malformed id without querying or deleting', async () => {
    await expectNotFound(await call('abc'), 'Thread not found');
    expect(getThread).not.toHaveBeenCalled();
    expect(deleteThread).not.toHaveBeenCalled();
  });

  it('404 for a well-formed id that does not exist', async () => {
    vi.mocked(getThread).mockResolvedValueOnce(undefined);
    await expectNotFound(await call(THREAD_ID), 'Thread not found');
    expect(deleteThread).not.toHaveBeenCalled();
  });

  it('204 and deletes a found thread', async () => {
    const res = await call(THREAD_ID);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(deleteThread).toHaveBeenCalledWith(course.id, THREAD_ID);
  });
});
