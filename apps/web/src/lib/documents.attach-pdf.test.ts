import { beforeEach, describe, expect, it, vi } from 'vitest';

const DOC = vi.hoisted(() => '11111111-1111-4111-8111-111111111111');
const enqueueExtraction = vi.hoisted(() => vi.fn());
const deleteExtractions = vi.hoisted(() => vi.fn());
const extractPdf = vi.hoisted(() => vi.fn());
const storeFile = vi.hoisted(() => vi.fn());
const projectRows = vi.hoisted(() => vi.fn());
const sets = vi.hoisted(() => [] as Record<string, unknown>[]);
const tx = vi.hoisted(() => ({ open: false }));
const doc = vi.hoisted(() => ({
  id: DOC,
  projectId: 'p1',
  kind: 'pdf',
  filePath: null as string | null,
  pageCount: null,
  originalPath: 'p1/d1.original.pptx',
}));

vi.mock('@/core/extraction/enqueue', () => ({ enqueueExtraction }));
// Partial: `pages-store`, which attachPdf uses for the lock and the upload set, imports the rest of the store.
vi.mock('@/core/extraction/store', async (orig) => ({
  ...(await orig<typeof import('@/core/extraction/store')>()),
  deleteExtractions,
}));
vi.mock('@/lib/pdf', () => ({ extractPdf, guessTitle: vi.fn() }));
vi.mock('@/lib/files', () => ({
  storeFile,
  removeStoredFile: vi.fn(),
  sha256: () => 'hash-of-bytes',
}));
vi.mock('@/lib/convert', () => ({ ConvertUnavailable: class extends Error {}, officeToPdf: vi.fn() }));
vi.mock('@/db/client', async () => {
  const { getTableName } = await import('drizzle-orm');
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.from = (table: Parameters<typeof getTableName>[0]) => ({
    where: () => ({ limit: async () => (getTableName(table) === 'projects' ? projectRows() : [doc]) }),
  });
  chain.where = async () => undefined;
  chain.delete = self;
  chain.insert = self;
  chain.values = async () => undefined;
  chain.execute = async () => undefined;
  chain.transaction = async (fn: (tx: unknown) => Promise<unknown>) => {
    tx.open = true;
    try {
      return await fn(chain);
    } finally {
      tx.open = false;
    }
  };
  chain.update = self;
  chain.set = (v: Record<string, unknown>) => {
    sets.push(v);
    return chain;
  };
  return { db: chain };
});

import { attachPdf } from './documents';

describe('attachPdf extraction enqueue', () => {
  beforeEach(() => {
    enqueueExtraction.mockReset();
    deleteExtractions.mockReset();
    extractPdf.mockReset().mockResolvedValue({ pages: ['a', 'b'], pageCount: 2 });
    storeFile.mockReset().mockResolvedValue('p1/d1.pdf');
    projectRows.mockReset().mockResolvedValue([{ kind: 'research' }]);
    sets.length = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('keeps the original hash for a deck with an original', async () => {
    enqueueExtraction.mockResolvedValue({ queued: true });
    await attachPdf('p1', DOC, new Uint8Array([1]));
    expect(sets.some((s) => 'contentHash' in s)).toBe(false);
  });

  it('hashes the PDF for a paper stub without an original', async () => {
    const original = doc.originalPath;
    Object.assign(doc, { originalPath: null });
    try {
      await attachPdf('p1', DOC, new Uint8Array([1]));
      expect(sets.some((s) => s.contentHash === 'hash-of-bytes')).toBe(true);
    } finally {
      Object.assign(doc, { originalPath: original });
    }
  });

  it('drops the rows read from the old PDF with the page swap when it replaces one', async () => {
    Object.assign(doc, { filePath: 'p1/d1.pdf' });
    const inTx: boolean[] = [];
    deleteExtractions.mockImplementation(async () => inTx.push(tx.open));
    try {
      await attachPdf('p1', DOC, new Uint8Array([1]));
      expect(deleteExtractions.mock.calls).toEqual([[expect.anything(), DOC, ['pdf-v2', 'pdf-v1']]]);
      expect(inTx).toEqual([true]);
      expect(storeFile.mock.invocationCallOrder[0]).toBeLessThan(
        deleteExtractions.mock.invocationCallOrder[0] as number,
      );
    } finally {
      Object.assign(doc, { filePath: null });
    }
  });

  it('deletes no rows on a first rendering', async () => {
    await attachPdf('p1', DOC, new Uint8Array([1]));
    expect(deleteExtractions).not.toHaveBeenCalled();
  });

  it('deletes no rows when the new PDF cannot be read', async () => {
    Object.assign(doc, { filePath: 'p1/d1.pdf' });
    extractPdf.mockRejectedValue(new Error('bad pdf'));
    try {
      await expect(attachPdf('p1', DOC, new Uint8Array([1]))).rejects.toThrow();
      expect(deleteExtractions).not.toHaveBeenCalled();
      expect(storeFile).not.toHaveBeenCalled();
    } finally {
      Object.assign(doc, { filePath: null });
    }
  });

  it('enqueues the deck with its new rendering', async () => {
    enqueueExtraction.mockResolvedValue({ queued: true });
    await attachPdf('p1', DOC, new Uint8Array([1]));
    expect(enqueueExtraction).toHaveBeenCalledTimes(1);
    expect(enqueueExtraction.mock.calls[0]?.[1]).toMatchObject({
      id: DOC,
      filePath: 'p1/d1.pdf',
      pageCount: 2,
      originalPath: 'p1/d1.original.pptx',
    });
  });

  it('enqueues a course document without an original with its new rendering', async () => {
    projectRows.mockResolvedValue([{ kind: 'course' }]);
    Object.assign(doc, { originalPath: null, filePath: 'p1/d1.pdf' });
    try {
      await attachPdf('p1', DOC, new Uint8Array([1]));
      expect(enqueueExtraction).toHaveBeenCalledTimes(1);
      expect(enqueueExtraction.mock.calls[0]?.[1]).toMatchObject({
        id: DOC,
        filePath: 'p1/d1.pdf',
        pageCount: 2,
        originalPath: null,
      });
    } finally {
      Object.assign(doc, { originalPath: 'p1/d1.original.pptx', filePath: null });
    }
  });

  it('still resolves when the project lookup throws', async () => {
    projectRows.mockRejectedValue(new TypeError('secret detail'));
    Object.assign(doc, { originalPath: null });
    try {
      await expect(attachPdf('p1', DOC, new Uint8Array([1]))).resolves.toBeUndefined();
      expect(enqueueExtraction).not.toHaveBeenCalled();
      expect(console.warn).toHaveBeenCalledWith('[extract] enqueue failed', 'TypeError');
    } finally {
      Object.assign(doc, { originalPath: 'p1/d1.original.pptx' });
    }
  });

  it('does not enqueue a research document without an original (a paper stub)', async () => {
    const original = doc.originalPath;
    Object.assign(doc, { originalPath: null });
    try {
      await attachPdf('p1', DOC, new Uint8Array([1]));
      expect(enqueueExtraction).not.toHaveBeenCalled();
    } finally {
      Object.assign(doc, { originalPath: original });
    }
  });

  it('still resolves when enqueueing throws', async () => {
    enqueueExtraction.mockRejectedValue(new TypeError('secret detail'));
    await expect(attachPdf('p1', DOC, new Uint8Array([1]))).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith('[extract] enqueue failed', 'TypeError');
  });
});
