// Content-hash dedupe for uploaded documents: one place that hashes legacy rows lazily and finds a document in a
// project whose source bytes match. Shared by the MCP upload tools and the Lemida importer.
import { and, asc, eq, gt, isNotNull, isNull, or, type SQL } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { type Document, documents } from '@/db/schema';
import { readStoredFile, sha256 } from '@/lib/files';

/** A document's source bytes live at its original upload (pptx) or its PDF. */
export const sourceRel = (d: { originalPath: string | null; filePath: string | null }): string | null =>
  d.originalPath ?? d.filePath;

export interface BackfillOptions {
  /** Limit to one project; omit to walk every project. */
  projectId?: string;
  /** Rows per keyset page. */
  batch?: number;
  signal?: AbortSignal;
  /** Called after each full batch (a job uses it to extend its lease). */
  onBatch?: () => Promise<unknown>;
  readFile?: (rel: string) => Promise<Uint8Array>;
  /** Stop after reading this many rows (hashed plus unreadable), even mid-page. Omit for no limit. */
  maxRows?: number;
}

export interface BackfillResult {
  hashed: number;
  /** Rows whose file could not be read; they stay NULL and are retried on the next run. */
  unreadable: number;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  throw signal.reason ?? new DOMException('aborted', 'AbortError');
}

/**
 * Set `content_hash` (sha256 of the source bytes) on documents that lack one. Idempotent and cheap once the legacy
 * rows are done. Never overwrites a hash written concurrently.
 */
export async function backfillContentHashes(exec: Db, opts: BackfillOptions = {}): Promise<BackfillResult> {
  const maxRows = opts.maxRows ?? Number.POSITIVE_INFINITY;
  const batch = Math.min(opts.batch ?? 50, maxRows);
  const read = opts.readFile ?? readStoredFile;
  let hashed = 0;
  let unreadable = 0;
  let cursor: string | undefined;
  for (;;) {
    throwIfAborted(opts.signal);
    const conds: (SQL | undefined)[] = [
      isNull(documents.contentHash),
      or(isNotNull(documents.originalPath), isNotNull(documents.filePath)),
      opts.projectId ? eq(documents.projectId, opts.projectId) : undefined,
      cursor ? gt(documents.id, cursor) : undefined,
    ];
    const rows = await exec
      .select({ id: documents.id, originalPath: documents.originalPath, filePath: documents.filePath })
      .from(documents)
      .where(and(...conds))
      .orderBy(asc(documents.id))
      .limit(batch);
    for (const r of rows) {
      if (hashed + unreadable >= maxRows) break;
      throwIfAborted(opts.signal);
      const rel = sourceRel(r);
      if (!rel) continue;
      let bytes: Uint8Array;
      try {
        bytes = await read(rel);
      } catch {
        unreadable += 1;
        continue;
      }
      await exec
        .update(documents)
        .set({ contentHash: sha256(bytes) })
        .where(and(eq(documents.id, r.id), isNull(documents.contentHash)));
      hashed += 1;
    }
    const last = rows[rows.length - 1];
    if (rows.length < batch || !last || hashed + unreadable >= maxRows) break;
    cursor = last.id;
    await opts.onBatch?.();
  }
  return { hashed, unreadable };
}

/** Most legacy rows one `findDuplicate` call hashes inline; the boot `hash-backfill` job does the rest. */
export const FIND_DUPLICATE_BACKFILL_ROWS = 25;

/**
 * An existing document in the project with the same source bytes. Hashes up to FIND_DUPLICATE_BACKFILL_ROWS of
 * the project's legacy rows first (so a recent deck added before hashing still matches), then looks the hash up.
 * The cap keeps the upload request fast; the boot `hash-backfill` job is the completeness guarantee.
 */
export async function findDuplicate(
  exec: Db,
  projectId: string,
  hash: string,
): Promise<Document | undefined> {
  await backfillContentHashes(exec, { projectId, maxRows: FIND_DUPLICATE_BACKFILL_ROWS });
  const [hit] = await exec
    .select()
    .from(documents)
    .where(and(eq(documents.projectId, projectId), eq(documents.contentHash, hash)))
    .limit(1);
  return hit;
}
