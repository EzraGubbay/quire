import { beforeEach, describe, expect, it, vi } from 'vitest';

const DOC = vi.hoisted(() => '11111111-1111-4111-8111-111111111111');
const enqueueExtraction = vi.hoisted(() => vi.fn());
const sets = vi.hoisted(() => [] as Record<string, unknown>[]);
const doc = vi.hoisted(() => ({
  id: DOC,
  projectId: 'p1',
  kind: 'pdf',
  filePath: null,
  pageCount: null,
  originalPath: 'p1/d1.original.pptx',
}));

vi.mock('@/core/extraction/enqueue', () => ({ enqueueExtraction }));
vi.mock('@/lib/pdf', () => ({
  extractPdf: async () => ({ pages: ['a', 'b'], pageCount: 2 }),
  guessTitle: vi.fn(),
}));
vi.mock('@/lib/files', () => ({
  storeFile: async () => 'p1/d1.pdf',
  removeStoredFile: vi.fn(),
  sha256: () => 'hash-of-bytes',
}));
vi.mock('@/lib/convert', () => ({ ConvertUnavailable: class extends Error {}, officeToPdf: vi.fn() }));
vi.mock('@/db/client', () => {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.from = self;
  chain.where = () => Object.assign(Promise.resolve(undefined), { limit: async () => [doc] });
  chain.delete = self;
  chain.insert = self;
  chain.values = async () => undefined;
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

  it('does not enqueue a document without an original (a paper stub)', async () => {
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
