// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PdfReadError } from '@/lib/pdf-read-error';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'quire-deck-route-'));
process.env.FILES_DIR = tmp; // lib/files.ts reads it at module load
afterAll(() => rm(tmp, { recursive: true, force: true }));
const incoming = () => readdir(path.join(tmp, '.incoming')).catch(() => [] as string[]);

const h = vi.hoisted(() => ({ getSession: vi.fn(), createDeckDocument: vi.fn() }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}) }));
vi.mock('@/lib/documents', () => ({ createDeckDocument: h.createDeckDocument }));
vi.mock('@/lib/projects', () => ({
  getProjectBySlug: vi.fn(async () => ({ id: 'p1', slug: 'algo' })),
  projectBase: () => '/c/algo',
}));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/sessions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sessions')>()),
  getSession: h.getSession,
}));

const { POST } = await import('./route');

const post = (name: string) =>
  POST(
    new Request('http://x/deck', {
      method: 'POST',
      body: new Uint8Array([1, 2, 3]),
      headers: { 'content-type': 'application/octet-stream', 'x-upload-name': encodeURIComponent(name) },
    }),
    { params: Promise.resolve({ slug: 'algo', sessionId: 's5' }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  h.getSession.mockResolvedValue({ id: 's5', kind: 'lecture', number: 5, title: '' });
  h.createDeckDocument.mockResolvedValue({ id: 'd1', filePath: null });
});

describe('POST /api/projects/:slug/sessions/:id/deck', () => {
  it('returns a warning when the file name names another session', async () => {
    const res = await post('Lecture 3.pdf');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe('d1');
    expect(body.warning).toMatch(/looks like Lecture 3.*attached to Lecture 5/);
  });

  it('returns only the id when the name matches', async () => {
    const res = await post('Lecture 5.pdf');
    expect(await res.json()).toEqual({ id: 'd1' });
  });

  it('streams the body: passes the bytes on, accepts a unicode name and leaves no spool', async () => {
    const res = await post('הרצאה 5.pdf');
    expect(res.status).toBe(200);
    expect(h.createDeckDocument.mock.calls[0]?.[1]).toMatchObject({ fileName: 'הרצאה 5.pdf' });
    expect(Array.from((h.createDeckDocument.mock.calls[0]?.[1]?.data ?? []) as Uint8Array)).toEqual([
      1, 2, 3,
    ]);
    expect(await incoming()).toEqual([]);
  });

  it('hands a pptx to the deck store as the spool file, not as bytes', async () => {
    const res = await post('Lecture 5.pptx');
    expect(res.status).toBe(200);
    const upload = h.createDeckDocument.mock.calls[0]?.[1];
    expect(upload.data).toBeUndefined();
    expect(upload.spool).toMatchObject({ size: 3 });
    expect(await incoming()).toEqual([]);
  });

  it('rejects a bad extension with 400 and an empty body with Choose a file.', async () => {
    const bad = await post('a.txt');
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'Only PDF, PPTX, KEY or ODP files are accepted.' });
    const empty = await POST(
      new Request('http://x/deck', { method: 'POST', headers: { 'x-upload-name': 'a.pdf' } }),
      { params: Promise.resolve({ slug: 'algo', sessionId: 's5' }) },
    );
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: 'Choose a file.' });
  });

  it('413 when the declared length is over 100 MB', async () => {
    const res = await POST(
      new Request('http://x/deck', {
        method: 'POST',
        headers: { 'x-upload-name': 'a.pdf', 'content-length': String(100 * 1024 * 1024 + 1) },
      }),
      { params: Promise.resolve({ slug: 'algo', sessionId: 's5' }) },
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'a.pdf is larger than 100 MB.' });
  });

  it('still accepts a legacy multipart upload', async () => {
    const fd = new FormData();
    fd.append('file', new File([new Uint8Array([1, 2, 3])], 'Lecture 5.pdf', { type: 'application/pdf' }));
    const res = await POST(new Request('http://x/deck', { method: 'POST', body: fd }), {
      params: Promise.resolve({ slug: 'algo', sessionId: 's5' }),
    });
    expect(await res.json()).toEqual({ id: 'd1' });
  });

  it('422 shows generic name-prefixed text, logs the cause and removes the spool', async () => {
    const cause = new Error('bad file');
    h.createDeckDocument.mockRejectedValue(cause);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post('Lecture 5.pdf');
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Lecture 5.pdf: Could not save that file. Try again.' });
    expect(log).toHaveBeenCalledWith('[intake] deck create failed:', cause);
    log.mockRestore();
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
  });

  describe('caller check', () => {
    afterEach(() => {
      for (const k of ['AUTH_MODE', 'AUTH_GITHUB_ID', 'AUTH_GITHUB_SECRET', 'ALLOWED_GITHUB_LOGIN']) {
        delete process.env[k];
      }
    });

    it('github mode without credentials -> 401 before any work', async () => {
      process.env.AUTH_MODE = 'github';
      process.env.AUTH_GITHUB_ID = 'id';
      process.env.AUTH_GITHUB_SECRET = 'secret';
      process.env.ALLOWED_GITHUB_LOGIN = 'owner';
      const res = await post('Lecture 5.pdf');
      expect(res.status).toBe(401);
      expect(h.createDeckDocument).not.toHaveBeenCalled();
    });
  });
});
