import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const sets = vi.hoisted(() => [] as Record<string, unknown>[]);
const row = vi.hoisted(() => ({
  id: 'd1',
  projectId: 'p1',
  kind: 'pdf',
  filePath: null,
  originalPath: null,
}));
const officeToPdf = vi.hoisted(() => vi.fn());
const files = vi.hoisted(() => ({ stored: '' }));

vi.mock('@/core/extraction/enqueue', () => ({ enqueueExtraction: vi.fn() }));
vi.mock('@/lib/pdf', () => ({ extractPdf: vi.fn(), guessTitle: () => 'Title' }));
vi.mock('@/lib/files', () => ({
  storeFile: async () => 'p1/d1.original.pptx',
  storeSpooledFile: async () => 'p1/d1.original.pptx',
  filePath: () => files.stored,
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

let dir = '';
afterAll(() => (dir ? rm(dir, { recursive: true, force: true }) : undefined));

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

  it('stores generic conversion text and logs the cause for an unexpected failure', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const row = await createDeckDocument('p1', { fileName: 'deck.pptx', data: new Uint8Array([1]) });
    expect(row.conversionError).not.toContain('converter down');
    expect(row.conversionError).toMatch(/^Conversion failed\./);
    expect(sets).toContainEqual({ conversionError: row.conversionError });
    expect(log).toHaveBeenCalledWith('[documents] deck conversion failed:', expect.any(Error));
    log.mockRestore();
  });

  it('keeps the deliberate text when conversion is not configured', async () => {
    const { ConvertUnavailable } = await import('@/lib/convert');
    officeToPdf.mockRejectedValue(new ConvertUnavailable());
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const row = await createDeckDocument('p1', { fileName: 'deck.pptx', data: new Uint8Array([1]) });
    expect(row.conversionError).toMatch(/^No conversion service/);
    expect(log).toHaveBeenCalledWith('[documents] deck conversion failed:', expect.any(ConvertUnavailable));
    log.mockRestore();
  });

  it('renames a spooled deck into storage and hands conversion a file-backed Blob, not a Buffer', async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'quire-deck-spool-'));
    files.stored = path.join(dir, 'stored.pptx');
    await writeFile(files.stored, new Uint8Array([9, 9, 9]));
    officeToPdf.mockResolvedValue(new Uint8Array([1]));
    await createDeckDocument('p1', {
      fileName: 'deck.pptx',
      spool: { path: '/spool/x', size: 3, hash: 'spool-hash' },
    });
    expect(sets).toContainEqual({ originalPath: 'p1/d1.original.pptx', contentHash: 'spool-hash' });
    const sent = officeToPdf.mock.calls[0]?.[0];
    expect(sent).not.toBeInstanceOf(Uint8Array); // a lazily read Blob, not the bytes
    expect(sent.size).toBe(3);
  });

  it('refuses a spooled PDF deck (parsing needs the bytes)', async () => {
    await expect(
      createDeckDocument('p1', { fileName: 'deck.pdf', spool: { path: '/spool/x', size: 3, hash: 'h' } }),
    ).rejects.toThrow(/bytes in memory/);
  });
});
