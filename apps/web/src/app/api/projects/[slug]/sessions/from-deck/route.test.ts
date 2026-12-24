// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PdfReadError } from '@/lib/pdf-read-error';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'quire-from-deck-'));
process.env.FILES_DIR = tmp; // lib/files.ts reads it at module load
afterAll(() => rm(tmp, { recursive: true, force: true }));
const incoming = () => readdir(path.join(tmp, '.incoming')).catch(() => [] as string[]);

const h = vi.hoisted(() => ({
  createSession: vi.fn(),
  deleteSession: vi.fn(),
  createDeckDocument: vi.fn(),
  project: { id: 'p1', slug: 'algo', kind: 'course' } as { id: string; slug: string; kind: string } | null,
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}) }));
vi.mock('@/lib/documents', () => ({ createDeckDocument: h.createDeckDocument }));
vi.mock('@/lib/projects', () => ({
  getProjectBySlug: vi.fn(async () => h.project),
  projectBase: () => '/c/algo',
}));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sessions')>()),
  createSession: h.createSession,
  deleteSession: h.deleteSession,
}));

const { POST } = await import('./route');
const { revalidatePath } = await import('next/cache');

const post = (name: string, headers: Record<string, string> = { 'x-upload-kind': 'lecture' }) =>
  POST(
    new Request('http://x/from-deck', {
      method: 'POST',
      body: new Uint8Array([1, 2, 3]),
      headers: {
        'content-type': 'application/octet-stream',
        'x-upload-name': encodeURIComponent(name),
        ...headers,
      },
    }),
    { params: Promise.resolve({ slug: 'algo' }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  h.project = { id: 'p1', slug: 'algo', kind: 'course' };
  h.createSession.mockResolvedValue({ id: 's7', kind: 'lecture', number: 7, title: 'Graphs' });
  h.createDeckDocument.mockResolvedValue({ id: 'd1', filePath: null });
  h.deleteSession.mockResolvedValue(undefined);
});
afterEach(() => {
  for (const k of ['AUTH_MODE', 'AUTH_GITHUB_ID', 'AUTH_GITHUB_SECRET', 'ALLOWED_GITHUB_LOGIN']) {
    delete process.env[k];
  }
});

describe('POST /api/projects/:slug/sessions/from-deck', () => {
  it('creates a session from the file name, attaches the streamed deck and revalidates', async () => {
    const res = await post('Lecture 7 - Graphs.pptx');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 's7', documentId: 'd1' });
    expect(h.createSession).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ kind: 'lecture', number: 7, title: 'Graphs' }),
    );
    const upload = h.createDeckDocument.mock.calls[0]?.[1];
    expect(upload).toMatchObject({ sessionId: 's7', fileName: 'Lecture 7 - Graphs.pptx' });
    expect(upload.data).toBeUndefined();
    expect(upload.spool).toMatchObject({ size: 3 });
    expect(revalidatePath).toHaveBeenCalledWith('/c/algo/lectures');
    expect(revalidatePath).toHaveBeenCalledWith('/c/algo/documents');
    expect(await incoming()).toEqual([]);
  });

  it('rejects an unknown kind before creating anything', async () => {
    const res = await post('Lecture 7.pdf', { 'x-upload-kind': 'seminar' });
    expect(res.status).toBe(400);
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('refuses a multipart body with 415 before reading it', async () => {
    const res = await post('Lecture 7.pdf', {
      'x-upload-kind': 'lecture',
      'content-type': 'multipart/form-data; boundary=x',
    });
    expect(res.status).toBe(415);
    expect(h.createSession).not.toHaveBeenCalled();
    expect(h.createDeckDocument).not.toHaveBeenCalled();
  });

  it('rejects a bad extension before creating a session', async () => {
    const res = await post('notes.txt');
    expect(res.status).toBe(400);
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('404 for an unknown course and 400 for a non-course project', async () => {
    h.project = null;
    expect((await post('a.pdf')).status).toBe(404);
    h.project = { id: 'p2', slug: 'algo', kind: 'research' };
    expect((await post('a.pdf')).status).toBe(400);
    expect(h.createSession).not.toHaveBeenCalled();
  });

  it('422 removes the empty session and the spool when the deck fails', async () => {
    const cause = new Error('bad file');
    h.createDeckDocument.mockRejectedValue(cause);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post('Lecture 7.pdf');
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Lecture 7.pdf: Could not save that file. Try again.' });
    expect(log).toHaveBeenCalledWith('[intake] deck create failed:', cause);
    log.mockRestore();
    expect(h.deleteSession).toHaveBeenCalledWith('p1', 's7');
    expect(await incoming()).toEqual([]);
  });

  it('422 says where to drop the file when the number is taken, and deletes no session', async () => {
    const { SessionNumberTakenError } = await import('@/lib/sessions');
    h.createSession.mockRejectedValue(new SessionNumberTakenError('lecture', 7));
    const res = await post('Lecture 7.pdf');
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      error: 'Lecture 7.pdf: Lecture 7 already exists. Drop the file on Lecture 7 to add it there.',
    });
    expect(h.createDeckDocument).not.toHaveBeenCalled();
    expect(h.deleteSession).not.toHaveBeenCalled();
    expect(await incoming()).toEqual([]);
  });

  it('422 keeps a PdfReadError as read-error text and does not log it', async () => {
    h.createDeckDocument.mockRejectedValue(new PdfReadError('Invalid PDF structure.'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post('broken.pdf');
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Could not read broken.pdf: Invalid PDF structure.' });
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    expect(h.deleteSession).toHaveBeenCalledWith('p1', 's7');
  });

  it('github mode without credentials -> 401 before any work', async () => {
    process.env.AUTH_MODE = 'github';
    process.env.AUTH_GITHUB_ID = 'id';
    process.env.AUTH_GITHUB_SECRET = 'secret';
    process.env.ALLOWED_GITHUB_LOGIN = 'owner';
    const res = await post('Lecture 7.pdf');
    expect(res.status).toBe(401);
    expect(h.createSession).not.toHaveBeenCalled();
  });
});
