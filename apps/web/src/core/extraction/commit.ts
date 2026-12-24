// Writes an extraction job's sets only while the document still holds the source the job read. The check and the
// writes share one transaction under the document's page lock, the lock attachPdf holds while it drops the rows of
// a replaced PDF, so a replacement either lands first (the check fails, nothing is written) or after (it drops what
// was written). Data access only: the file access is injected.
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { documents, pageExtractions } from '@/db/schema';
import { lockDocumentPages } from './pages-store';
import { type ExtractedPage, type Extractor, writeExtraction } from './store';

export interface ExtractionSet {
  extractor: Extractor;
  version: number;
  pages: ExtractedPage[];
  sourceHash: string;
}

/** The facts of the document row the job read. */
export interface SourceSnapshot {
  id: string;
  filePath: string | null;
  originalPath: string | null;
  pageCount: number | null;
}

export interface SourceFiles {
  read(rel: string): Promise<Uint8Array>;
  /** The byte length of a stored file, without reading it. */
  size(rel: string): Promise<number>;
}

/** What must still hold for the run to stand. */
export interface ExpectedSource {
  /** sha256 and length of the PDF bytes the job read. */
  pdfHash?: string;
  pdfSize?: number;
  /** Sets the run wrote, which must still have rows: attaching the same file again drops them. */
  present?: readonly { extractor: Extractor; version: number }[];
}

export const sameSource = (a: Omit<SourceSnapshot, 'id'>, b: Omit<SourceSnapshot, 'id'>): boolean =>
  a.filePath === b.filePath && a.originalPath === b.originalPath && a.pageCount === b.pageCount;

/**
 * False, with nothing written, when the document is gone, its row no longer matches `doc`, a set in
 * `expected.present` has no rows, or the file no longer has `expected.pdfSize` bytes or hashes to
 * `expected.pdfHash`. The file is hashed because a replaced PDF keeps its path; the size is compared first, so a
 * file of another length is never read under the lock. An empty `sets` list only checks.
 */
export async function writeExtractionsIfCurrent(
  db: Db,
  files: SourceFiles,
  doc: SourceSnapshot,
  sets: readonly ExtractionSet[],
  expected: ExpectedSource,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockDocumentPages(tx, doc.id);
    const [row] = await tx
      .select({
        filePath: documents.filePath,
        originalPath: documents.originalPath,
        pageCount: documents.pageCount,
      })
      .from(documents)
      .where(eq(documents.id, doc.id))
      .limit(1);
    if (!row || !sameSource(doc, row)) return false;
    for (const { extractor, version } of expected.present ?? []) {
      const [kept] = await tx
        .select({ pageNo: pageExtractions.pageNo })
        .from(pageExtractions)
        .where(
          and(
            eq(pageExtractions.documentId, doc.id),
            eq(pageExtractions.extractor, extractor),
            eq(pageExtractions.version, version),
          ),
        )
        .limit(1);
      if (!kept) return false;
    }
    const { pdfHash, pdfSize } = expected;
    if (pdfHash !== undefined || pdfSize !== undefined) {
      if (!row.filePath) return false;
      // A stat or read error rolls the transaction back and the job is retried.
      if (pdfSize !== undefined && (await files.size(row.filePath)) !== pdfSize) return false;
      if (pdfHash !== undefined) {
        const bytes = await files.read(row.filePath);
        if (createHash('sha256').update(bytes).digest('hex') !== pdfHash) return false;
      }
    }
    for (const s of sets)
      await writeExtraction(tx, doc.id, s.extractor, s.version, s.pages, { sourceHash: s.sourceHash });
    return true;
  });
}
