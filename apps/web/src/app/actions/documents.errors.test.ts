// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  resolveReference: vi.fn(),
  downloadPdf: vi.fn(),
  createPdfDocument: vi.fn(),
  createPaperStub: vi.fn(),
  attachPdf: vi.fn(),
}));

vi.mock('@/lib/require-viewer', () => ({
  requireViewer: vi.fn(async () => ({ userId: 'u1', role: 'user', via: 'session' })),
}));
vi.mock('@/lib/projects', () => ({
  getOwnedProjectBySlug: vi.fn(async () => ({ id: 'p1', slug: 'algo', kind: 'course' })),
  projectBase: () => '/c/algo',
}));
vi.mock('@/lib/documents', () => ({
  attachPdf: h.attachPdf,
  createFolder: vi.fn(),
  createMarkdownDocument: vi.fn(),
  createPaperStub: h.createPaperStub,
  createPdfDocument: h.createPdfDocument,
  deleteDocument: vi.fn(),
  deleteFolder: vi.fn(),
  getDocument: vi.fn(),
  getFolder: vi.fn(),
  moveDocument: vi.fn(),
  updateDocument: vi.fn(),
}));
vi.mock('@/lib/ingest', async (orig) => ({
  ...(await orig<typeof import('@/lib/ingest')>()),
  resolveReference: h.resolveReference,
  downloadPdf: h.downloadPdf,
}));
vi.mock('@/lib/notes', () => ({ syncLinks: vi.fn() }));
vi.mock('@/lib/ai/index', () => ({ indexOwner: vi.fn(async () => {}), removeOwner: vi.fn(async () => {}) }));
vi.mock('@/db/client', () => ({ db: {} }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: vi.fn(),
}));
vi.mock('next/server', () => ({ after: vi.fn() }));

const { importReferenceAction, attachPdfAction } = await import('./documents');
const { RefLookupError } = await import('@/lib/ref-lookup-error');
const { PdfReadError } = await import('@/lib/pdf-read-error');

const importRef = (reference: string) => {
  const fd = new FormData();
  fd.set('slug', 'algo');
  fd.set('reference', reference);
  return importReferenceAction({}, fd);
};
const attach = () => {
  const fd = new FormData();
  fd.set('slug', 'algo');
  fd.set('documentId', 'd1');
  fd.set('file', new File([new Uint8Array([1])], 'a.pdf', { type: 'application/pdf' }));
  return attachPdfAction({}, fd);
};

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.clearAllMocks();
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('importReferenceAction errors', () => {
  it('keeps a deliberate lookup message', async () => {
    h.resolveReference.mockRejectedValue(new RefLookupError('arXiv has no record for 1234.5678'));
    expect((await importRef('arXiv:1234.5678')).error).toBe('arXiv has no record for 1234.5678');
    expect(log).not.toHaveBeenCalled();
  });

  it('shows generic text and logs the cause for an unexpected lookup failure', async () => {
    const cause = new TypeError('fetch failed');
    h.resolveReference.mockRejectedValue(cause);
    expect((await importRef('arXiv:1234.5678')).error).toBe('Could not fetch that reference. Try again.');
    expect(log).toHaveBeenCalledWith('[import-reference] lookup failed:', cause);
  });

  it('keeps a deliberate download message for a direct link', async () => {
    h.resolveReference.mockResolvedValue({ title: 't', authors: [], pdfUrl: 'https://x.org/a.pdf' });
    h.downloadPdf.mockRejectedValue(new RefLookupError('Download failed (404)'));
    expect((await importRef('https://x.org/a.pdf')).error).toBe('Download failed (404)');
  });

  it('shows generic text and logs the cause when saving a downloaded PDF fails', async () => {
    const cause = new Error("ENOSPC: open '/data/files/x'");
    h.resolveReference.mockResolvedValue({ title: 't', authors: [], pdfUrl: 'https://x.org/a.pdf' });
    h.downloadPdf.mockResolvedValue({ data: new Uint8Array([1]), fileName: 'a.pdf' });
    h.createPdfDocument.mockRejectedValue(cause);
    const res = await importRef('https://x.org/a.pdf');
    expect(res.error).toBe('Could not fetch that reference. Try again.');
    expect(log).toHaveBeenCalledWith('[import-reference] lookup failed:', cause);
  });
});

describe('attachPdfAction errors', () => {
  it('keeps the PDF-parser message', async () => {
    h.attachPdf.mockRejectedValue(new PdfReadError('bad xref'));
    expect((await attach()).error).toBe('Could not read that PDF: bad xref');
    expect(log).not.toHaveBeenCalled();
  });

  it('shows generic text and logs the cause for an internal failure', async () => {
    const cause = new Error("ENOSPC: open '/data/files/x'");
    h.attachPdf.mockRejectedValue(cause);
    const res = await attach();
    expect(res.error).toBe('Could not save that PDF. Try again.');
    expect(log).toHaveBeenCalledWith('[attach-pdf] attach failed:', cause);
  });
});
