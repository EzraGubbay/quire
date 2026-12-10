import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { SpooledFile } from '@/core/intake/ingest';
import { filePath } from '@/lib/files';

export type SpoolResult = { ok: true; file: SpooledFile } | { ok: false; reason: 'too-large' | 'aborted' };

class TooLarge extends Error {}

/**
 * Streams a request body to a temp file under FILES_DIR/.incoming (same filesystem as storage, so a later rename
 * is cheap), computing sha256 and the byte count on the fly. Memory stays flat: only one chunk is held at a time
 * and the write stream applies backpressure. On overflow or error the partial file is removed.
 */
export async function spoolBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<SpoolResult> {
  const dir = filePath('.incoming');
  await mkdir(dir, { recursive: true });
  const target = filePath(`.incoming/${randomUUID()}`);
  const hash = createHash('sha256');
  let size = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.byteLength;
      if (size > maxBytes) return cb(new TooLarge());
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    const source = body ? Readable.fromWeb(body as never) : Readable.from([]);
    await pipeline(source, counter, createWriteStream(target));
  } catch (err) {
    await rm(target, { force: true });
    if (!(err instanceof TooLarge)) return { ok: false, reason: 'aborted' };
    // Release the upload connection instead of draining the rest of an oversized body.
    await body?.cancel().catch(() => {});
    return { ok: false, reason: 'too-large' };
  }
  return { ok: true, file: { path: target, size, hash: hash.digest('hex') } };
}

/** Removes a spool file; a no-op for null or after the file was renamed into storage. */
export async function discardSpool(file: SpooledFile | null): Promise<void> {
  if (file) await rm(file.path, { force: true });
}
