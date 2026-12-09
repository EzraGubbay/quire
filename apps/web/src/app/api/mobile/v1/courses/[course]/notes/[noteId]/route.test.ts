// @vitest-environment node
// GET /courses/{course}/notes/{noteId}: ETag, If-None-Match, resolved links.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Note } from '@/lib/mobile/schema';

const course = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', slug: 'algo', name: 'Algo', kind: 'course' };
const NOTE_ID = '0d6f6c3e-4f5a-4b0b-8f0e-9a6b1d2c3e4f';
const baseNote = {
  id: NOTE_ID,
  projectId: course.id,
  title: 'Lecture 3',
  slug: 'lecture-3',
  body: 'See [[Lecture 2]] and [[Nope#2]].',
  tags: [],
  folderId: null,
  sessionId: null,
  status: 'ready',
  error: null,
  createdAt: new Date('2026-11-01T08:00:00Z'),
  updatedAt: new Date('2026-11-02T12:00:00Z'),
};

vi.mock('@/lib/mcp/courses', () => ({ resolveCourse: vi.fn(async () => course) }));
vi.mock('@/lib/mobile/auth', () => ({
  authenticate: vi.fn(async (r: Request) =>
    r.headers.get('authorization') === 'Bearer dev-token'
      ? { login: 'local', tokenId: 'tok-1', deviceName: 'Phone', createdAt: new Date() }
      : null,
  ),
}));
const getNote = vi.fn(async (_p: string, _id: string): Promise<unknown> => baseNote);
const resolveTarget = vi.fn(
  async (_p: string, name: string): Promise<unknown> =>
    name === 'Lecture 2' ? { kind: 'note', id: 'note-2', title: 'Lecture 2' } : undefined,
);
vi.mock('@/lib/notes', () => ({
  getNote,
  resolveTarget,
  splitWikiName: (n: string) => ({ name: n.split('#')[0], anchor: n.split('#')[1] ?? null }),
}));
vi.mock('../context', () => ({ noteContexts: vi.fn(async () => new Map()) }));

const { GET } = await import('./route');

const call = (headers: Record<string, string> = {}) =>
  GET(new Request('http://localhost/x', { headers: { authorization: 'Bearer dev-token', ...headers } }), {
    params: Promise.resolve({ course: course.slug, noteId: NOTE_ID }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  getNote.mockResolvedValue(baseNote);
});

describe('GET /courses/{course}/notes/{noteId}', () => {
  it('401 without a token', async () => {
    const res = await GET(new Request('http://localhost/x'), {
      params: Promise.resolve({ course: course.slug, noteId: NOTE_ID }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get('etag')).toBeNull();
  });

  it('200 carries ETag, Cache-Control and resolved links', async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{32}"$/);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    const body = Note.parse(await res.json());
    expect(body.links).toEqual([
      { target: 'Lecture 2', resolvedId: 'note-2', kind: 'note' },
      { target: 'Nope#2', resolvedId: null, kind: null },
    ]);
    expect(resolveTarget).toHaveBeenCalledWith(course.id, 'Nope');
    expect(body.bodyNormalized).toBe(body.markdown);
  });

  it('bodyNormalized follows the web normalizer and changes the ETag with it', async () => {
    const plain = await call();
    getNote.mockResolvedValue({ ...baseNote, body: 'Math \\(x\\) here.' });
    const res = await call();
    const body = Note.parse(await res.json());
    expect(body.markdown).toBe('Math \\(x\\) here.');
    expect(body.bodyNormalized).toBe('Math $x$ here.');
    expect(res.headers.get('etag')).not.toBe(plain.headers.get('etag'));
  });

  it('If-None-Match with the ETag answers 304 and an empty body', async () => {
    const etag = (await call()).headers.get('etag') as string;
    const res = await call({ 'if-none-match': etag });
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe(etag);
    expect(await res.text()).toBe('');
  });

  it('a changed note or link resolution gives a new ETag and a 200', async () => {
    const etag = (await call()).headers.get('etag') as string;
    getNote.mockResolvedValue({ ...baseNote, updatedAt: new Date('2026-11-03T12:00:00Z') });
    const edited = await call({ 'if-none-match': etag });
    expect(edited.status).toBe(200);
    expect(edited.headers.get('etag')).not.toBe(etag);

    getNote.mockResolvedValue(baseNote);
    resolveTarget.mockImplementation(async () => ({ kind: 'document', id: 'doc-1', title: 'x' }));
    const relinked = await call({ 'if-none-match': etag });
    expect(relinked.status).toBe(200);
    expect(relinked.headers.get('etag')).not.toBe(etag);
  });
});
