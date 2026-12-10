import { beforeEach, describe, expect, it, vi } from 'vitest';

const sets = vi.hoisted(() => [] as Record<string, unknown>[]);
const row = vi.hoisted(() => ({
  id: 'd1',
  projectId: 'p1',
  kind: 'pdf',
  filePath: null,
  originalPath: null,
}));
const officeToPdf = vi.hoisted(() => vi.fn());

vi.mock('@/core/extraction/enqueue', () => ({ enqueueExtraction: vi.fn() }));
vi.mock('@/lib/pdf', () => ({ extractPdf: vi.fn(), guessTitle: () => 'Title' }));
vi.mock('@/lib/files', () => ({
  storeFile: async () => 'p1/d1.original.pptx',
  removeStoredFile: vi.fn(),
  sha256: (b: Uint8Array) => `hash-of-${b.byteLength}-bytes`,
}));
vi.mock('@/lib/convert', () => ({ ConvertUnavailable: class extends Error {}, officeToPdf }));
vi.mock('@/db/client', () => {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.insert = self;
  chain.values = () => Object.assign(Promise.resolve(undefined), { returning: async () => [row] });
  chain.update = self;
  chain.where = async () => undefined;
  chain.set = (v: Record<string, unknown>) => {
    sets.push(v);
    return chain;
  };
  return { db: chain };
});

import { createDeckDocument } from './documents';

describe('createDeckDocument', () => {
  beforeEach(() => {
    sets.length = 0;
    officeToPdf.mockReset();
    officeToPdf.mockRejectedValue(new Error('converter down'));
  });

  it('stores the hash of the original upload, not of a rendering', async () => {
    const data = new Uint8Array([1, 2, 3, 4, 5]);
    await createDeckDocument('p1', { fileName: 'deck.pptx', data });
    expect(sets).toContainEqual({ originalPath: 'p1/d1.original.pptx', contentHash: 'hash-of-5-bytes' });
  });
});
