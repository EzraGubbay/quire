// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ attachPdf: vi.fn() }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/server', () => ({ after: vi.fn() }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}) }));
vi.mock('@/lib/documents', () => ({ attachPdf: h.attachPdf }));
vi.mock('@/lib/projects', () => ({
  getProjectBySlug: vi.fn(async () => ({ id: 'p1', slug: 'algo', kind: 'course' })),
  projectBase: () => '/c/algo',
}));
vi.mock('@/lib/assert-caller', () => ({ assertRouteCaller: async () => null }));
vi.mock('@/db/client', () => ({ db: {} }));

const { POST } = await import('./route');
const { PdfReadError } = await import('@/lib/pdf-read-error');
const { DocumentNotFoundError } = await import('@/lib/document-not-found-error');

const post = () => {
  const fd = new FormData();
  fd.set('file', new File([new Uint8Array([1])], 'a.pdf', { type: 'application/pdf' }));
  return POST(new Request('http://x/pdf', { method: 'POST', body: fd }), {
    params: Promise.resolve({ slug: 'algo', docId: 'd1' }),
  });
};

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('document pdf route errors', () => {
  it('keeps the PDF-parser message', async () => {
    h.attachPdf.mockRejectedValue(new PdfReadError('bad xref'));
    const res = await post();
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Could not read that PDF: bad xref' });
    expect(log).not.toHaveBeenCalled();
  });

  it('answers 404 with the not-found message for a missing document, without logging', async () => {
    h.attachPdf.mockRejectedValue(new DocumentNotFoundError());
    const res = await post();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Document not found.' });
    expect(log).not.toHaveBeenCalled();
  });

  it('shows generic text and logs the cause for an internal failure', async () => {
    const cause = new Error("ENOSPC: open '/data/files/x'");
    h.attachPdf.mockRejectedValue(cause);
    const res = await post();
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'Could not save that PDF. Try again.' });
    expect(log).toHaveBeenCalledWith('[attach-pdf] attach failed:', cause);
  });
});
