// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'quire-spool-'));
process.env.FILES_DIR = tmp; // lib/files.ts reads it at module load

const { discardSpool, spoolBody } = await import('./upload-spool');
const { filePath, storeSpooledFile } = await import('./files');

afterAll(() => rm(tmp, { recursive: true, force: true }));

const bodyOf = (chunks: Uint8Array[], failAfter?: number) => {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (failAfter !== undefined && i === failAfter) return c.error(new Error('socket closed'));
      const chunk = chunks[i++];
      if (chunk) c.enqueue(chunk);
      else c.close();
    },
  });
};
const incoming = () => readdir(filePath('.incoming'));

describe('spoolBody', () => {
  it('writes the bytes to disk with the right size and sha256', async () => {
    const a = new Uint8Array(70000).fill(7);
    const b = new Uint8Array([1, 2, 3]);
    const res = await spoolBody(bodyOf([a, b]), 1_000_000);
    if (!res.ok) throw new Error('expected ok');
    const all = Buffer.concat([a, b]);
    expect(res.file.size).toBe(all.length);
    expect(res.file.hash).toBe(createHash('sha256').update(all).digest('hex'));
    expect(Buffer.compare(await readFile(res.file.path), all)).toBe(0);
    await discardSpool(res.file);
    expect(await incoming()).toEqual([]);
  });

  it('rejects a chunked body over the cap and leaves no file behind', async () => {
    const chunk = new Uint8Array(40).fill(1);
    const res = await spoolBody(bodyOf([chunk, chunk, chunk]), 100);
    expect(res).toEqual({ ok: false, reason: 'too-large' });
    expect(await incoming()).toEqual([]);
  });

  it('reports a stream error as aborted and leaves no file behind', async () => {
    const res = await spoolBody(bodyOf([new Uint8Array([1, 2]), new Uint8Array([3])], 1), 100);
    expect(res).toEqual({ ok: false, reason: 'aborted' });
    expect(await incoming()).toEqual([]);
  });

  it('treats a null body as an empty file', async () => {
    const res = await spoolBody(null, 100);
    if (!res.ok) throw new Error('expected ok');
    expect(res.file.size).toBe(0);
    await discardSpool(res.file);
  });

  it('storeSpooledFile moves the file into storage', async () => {
    const res = await spoolBody(bodyOf([new Uint8Array([9, 8, 7])]), 100);
    if (!res.ok) throw new Error('expected ok');
    const rel = await storeSpooledFile('proj', 'doc', 'pptx', res.file.path);
    expect(rel).toBe(path.join('proj', 'doc.pptx'));
    expect([...(await readFile(filePath(rel)))]).toEqual([9, 8, 7]);
    expect(await incoming()).toEqual([]);
  });
});
