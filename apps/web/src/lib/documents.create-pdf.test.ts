import { beforeEach, describe, expect, it, vi } from 'vitest';

const enqueueExtraction = vi.hoisted(() => vi.fn());
const projectLookup = vi.hoisted(() => vi.fn());
const sets = vi.hoisted(() => [] as Record<string, unknown>[]);
const row = vi.hoisted(() => ({ id: 'd1', projectId: 'p1', kind: 'pdf', filePath: null, pageCount: 2 }));

vi.mock('@/core/extraction/enqueue', () => ({ enqueueExtraction }));
vi.mock('@/lib/pdf', () => ({
  extractPdf: async () => ({ pages: ['a', 'b'], pageCount: 2 }),
  guessTitle: () => 'Title',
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
  chain.where = self;
  chain.limit = () => projectLookup();
  chain.insert = self;
  chain.values = () => Object.assign(Promise.resolve(undefined), { returning: async () => [row] });
  chain.update = self;
  chain.set = (v: Record<string, unknown>) => {
    sets.push(v);
    return chain;
  };
  return { db: chain };
});

import { createPdfDocument } from './documents';

const upload = { fileName: 'lecture.pdf', data: new Uint8Array([1]) };

describe('createPdfDocument extraction enqueue', () => {
  beforeEach(() => {
    enqueueExtraction.mockReset();
    projectLookup.mockReset();
    sets.length = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('enqueues a course PDF with its stored path and never a research one', async () => {
    projectLookup.mockResolvedValue([{ kind: 'course' }]);
    enqueueExtraction.mockResolvedValue({ queued: true });
    await createPdfDocument('p1', upload);
    expect(enqueueExtraction).toHaveBeenCalledTimes(1);
    expect(enqueueExtraction.mock.calls[0]?.[1]).toMatchObject({ id: 'd1', filePath: 'p1/d1.pdf' });
    enqueueExtraction.mockClear();
    projectLookup.mockResolvedValue([{ kind: 'research' }]);
    await createPdfDocument('p1', upload);
    expect(enqueueExtraction).not.toHaveBeenCalled();
  });

  it('stores the content hash with the file path, not on the insert', async () => {
    projectLookup.mockResolvedValue([{ kind: 'course' }]);
    enqueueExtraction.mockResolvedValue({ queued: true });
    await createPdfDocument('p1', upload);
    expect(sets).toContainEqual({ filePath: 'p1/d1.pdf', contentHash: 'hash-of-bytes' });
  });

  it('still resolves when the project lookup throws', async () => {
    projectLookup.mockRejectedValue(new TypeError('secret detail'));
    await expect(createPdfDocument('p1', upload)).resolves.toMatchObject({ id: 'd1', filePath: 'p1/d1.pdf' });
    expect(enqueueExtraction).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith('[extract] enqueue failed', 'TypeError');
  });

  it('still resolves when enqueueing throws', async () => {
    projectLookup.mockResolvedValue([{ kind: 'course' }]);
    enqueueExtraction.mockRejectedValue(new RangeError('secret detail'));
    await expect(createPdfDocument('p1', upload)).resolves.toMatchObject({ id: 'd1' });
    expect(console.warn).toHaveBeenCalledWith('[extract] enqueue failed', 'RangeError');
  });
});
