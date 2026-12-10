// @vitest-environment node
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PdfReadError } from '@/lib/pdf-read-error';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'quire-upload-route-'));
process.env.FILES_DIR = tmp; // lib/files.ts reads it at module load
afterAll(() => rm(tmp, { recursive: true, force: true }));
const incoming = () => readdir(path.join(tmp, '.incoming')).catch(() => [] as string[]);

const h = vi.hoisted(() => ({
  createDeckDocument: vi.fn(),
  after: vi.fn(),
  indexOwner: vi.fn(async () => {}),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/server', () => ({ after: h.after }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: h.indexOwner }));
vi.mock('@/lib/documents', () => ({ createDeckDocument: h.createDeckDocument }));
vi.mock('@/lib/projects', () => ({
  getProjectBySlug: vi.fn(async () => ({ id: 'p1', slug: 'algo', kind: 'course' })),
  projectBase: () => '/c/algo',
}));
vi.mock('@/lib/assert-caller', () => ({ assertRouteCaller: async () => null }));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('@/core/intake/limits', async (orig) => ({
  ...(await orig<typeof import('@/core/intake/limits')>()),
  MAX_UPLOAD_BYTES: 10,
}));

const { POST } = await import('./route');
const { revalidatePath } = await import('next/cache');

const FOLDER = '11111111-1111-4111-8111-111111111111';
const bytes = new Uint8Array([1, 2, 3]);
/** Raw-body upload: metadata rides in x-upload-* headers (each encodeURIComponent'd). */
const postRaw = (
  headers: Record<string, string>,
  body: BodyInit | null = bytes,
  init: Record<string, unknown> = {},
) =>
  POST(
    new Request('http://x/upload', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/octet-stream', ...headers },
      ...init,
    }),
    { params: Promise.resolve({ slug: 'algo' }) },
  );
const post = (fields: Record<string, string> = {}, name = 'deck.pptx') =>
  postRaw({
    'x-upload-name': encodeURIComponent(name),
    ...(fields.folderId !== undefined ? { 'x-upload-folder': encodeURIComponent(fields.folderId) } : {}),
    ...(fields.title !== undefined ? { 'x-upload-title': encodeURIComponent(fields.title) } : {}),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.createDeckDocument.mockResolvedValue({ id: 'd1', filePath: 'p1/d1.pdf' });
});

describe('POST /api/projects/:slug/documents/upload', () => {
  it('forwards the folder and title, defers indexing and revalidates', async () => {
    const res = await post({ folderId: FOLDER, title: ' My deck ' });
    expect(await res.json()).toEqual({ id: 'd1' });
    expect(h.createDeckDocument).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ fileName: 'deck.pptx', folderId: FOLDER, title: 'My deck' }),
    );
    expect(h.after).toHaveBeenCalledTimes(1);
    const task = h.after.mock.calls[0]?.[0] as () => Promise<unknown>;
    await task();
    expect(h.indexOwner).toHaveBeenCalledWith('p1', 'document', 'd1');
    expect(revalidatePath).toHaveBeenCalledWith('/c/algo/documents');
  });

  it('ignores a malformed folder id and does not index a deck without a rendering', async () => {
    h.createDeckDocument.mockResolvedValue({ id: 'd2', filePath: null });
    await post({ folderId: 'nope' });
    expect(h.createDeckDocument.mock.calls[0]?.[1]).toMatchObject({ folderId: null });
    expect(h.after).not.toHaveBeenCalled();
  });

  it('answers 422 with generic text and logs the cause', async () => {
    const cause = new Error('bad file');
    h.createDeckDocument.mockRejectedValue(cause);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post();
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'deck.pptx: Could not save that file. Try again.' });
    expect(log).toHaveBeenCalledWith('[intake] deck create failed:', cause);
    log.mockRestore();
  });

  it('422 keeps a PdfReadError as read-error text and does not log it', async () => {
    h.createDeckDocument.mockRejectedValue(new PdfReadError('Invalid PDF structure.'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post({}, 'broken.pdf');
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Could not read broken.pdf: Invalid PDF structure.' });
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('round-trips a unicode file name', async () => {
    const res = await post({}, 'הרצאה 1 – déck.pdf');
    expect(res.status).toBe(200);
    expect(h.createDeckDocument.mock.calls[0]?.[1]).toMatchObject({ fileName: 'הרצאה 1 – déck.pdf' });
  });

  it('hands a pdf to ingest as bytes (parsing needs them in memory)', async () => {
    await post({}, 'deck.pdf');
    expect(Array.from((h.createDeckDocument.mock.calls[0]?.[1]?.data ?? []) as Uint8Array)).toEqual([
      1, 2, 3,
    ]);
  });

  it('hands an office deck to ingest as the spool file, not bytes', async () => {
    await post();
    const upload = h.createDeckDocument.mock.calls[0]?.[1];
    expect(upload.data).toBeUndefined();
    expect(upload.spool).toMatchObject({ size: 3 });
  });

  it('rejects a bad extension with 400 before reading the body', async () => {
    const req = new Request('http://x/upload', {
      method: 'POST',
      body: bytes,
      headers: { 'x-upload-name': 'notes.txt' },
    });
    const res = await POST(req, { params: Promise.resolve({ slug: 'algo' }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Only PDF, PPTX, KEY or ODP files are accepted.' });
    expect(req.bodyUsed).toBe(false);
  });

  it('rejects a missing name and a zero content-length with Choose a file.', async () => {
    for (const res of [
      await postRaw({}),
      await postRaw({ 'x-upload-name': 'a.pdf', 'content-length': '0' }),
    ]) {
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'Choose a file.' });
    }
  });

  it('rejects a declared length over the cap with 413 before reading the body', async () => {
    const res = await postRaw({ 'x-upload-name': 'big.pdf', 'content-length': '11' });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'big.pdf is larger than 100 MB.' });
    expect(h.createDeckDocument).not.toHaveBeenCalled();
  });

  it('rejects a body that outgrows the cap while streaming with 413 and leaves no spool', async () => {
    const big = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(6));
      },
    });
    const res = await postRaw({ 'x-upload-name': 'big.pdf' }, big, { duplex: 'half' });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'big.pdf is larger than 100 MB.' });
    expect(await incoming()).toEqual([]);
  });

  it('rejects an empty body with Choose a file.', async () => {
    const res = await postRaw({ 'x-upload-name': 'a.pdf' }, null);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Choose a file.' });
  });

  it('rejects an undecodable header with 400', async () => {
    const res = await postRaw({ 'x-upload-name': '%E0%A4%A.pdf' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Could not read the upload.' });
  });

  it('still accepts a legacy multipart upload', async () => {
    const fd = new FormData();
    fd.append('file', new File([bytes], 'deck.pptx'));
    fd.append('folderId', FOLDER);
    const res = await POST(new Request('http://x/upload', { method: 'POST', body: fd }), {
      params: Promise.resolve({ slug: 'algo' }),
    });
    expect(await res.json()).toEqual({ id: 'd1' });
    expect(h.createDeckDocument.mock.calls[0]?.[1]).toMatchObject({
      fileName: 'deck.pptx',
      folderId: FOLDER,
    });
  });

  it('refuses a legacy multipart body whose declared length is over the cap before parsing it', async () => {
    const fd = new FormData();
    fd.append('file', new File([bytes], 'deck.pptx'));
    const req = new Request('http://x/upload', { method: 'POST', body: fd });
    const formData = vi.spyOn(req, 'formData');
    // MAX_UPLOAD_BYTES is mocked to 10; the cap allows 1 MB of multipart framing on top.
    const headers = new Headers(req.headers);
    headers.set('content-length', String(10 + 1024 * 1024 + 1));
    const big = new Request(req, { headers });
    const spy = vi.spyOn(big, 'formData');
    const res = await POST(big, { params: Promise.resolve({ slug: 'algo' }) });
    expect(res.status).toBe(413);
    expect(spy).not.toHaveBeenCalled();
    expect(formData).not.toHaveBeenCalled();
    expect(h.createDeckDocument).not.toHaveBeenCalled();
  });

  it('leaves .incoming empty after success and after a 422', async () => {
    await post();
    expect(await incoming()).toEqual([]);
    h.createDeckDocument.mockRejectedValue(new Error('bad file'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await post()).status).toBe(422);
    expect(await incoming()).toEqual([]);
  });
});
