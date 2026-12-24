// Writes an extraction job's sets only while the document still holds the source the job read. The check and the
// writes share one transaction under the document's page lock, the lock attachPdf holds while it drops the rows of
// a replaced PDF, so a replacement either lands first (the check fails, nothing is written) or after (it drops what
// was written). Data access only: the file read is injected.
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { documents } from '@/db/schema';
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

export const sameSource = (a: Omit<SourceSnapshot, 'id'>, b: Omit<SourceSnapshot, 'id'>): boolean =>
  a.filePath === b.filePath && a.originalPath === b.originalPath && a.pageCount === b.pageCount;

/**
 * False, with nothing written, when the document is gone, its row no longer matches `doc`, or `expected.pdfHash`
 * (the sha256 of the PDF bytes the job read) is given and the file now holds other bytes. The file is hashed
 * because a replaced PDF keeps its path. An empty `sets` list only checks.
 */
export async function writeExtractionsIfCurrent(
  db: Db,
  readFile: (rel: string) => Promise<Uint8Array>,
  doc: SourceSnapshot,
  sets: readonly ExtractionSet[],
  expected: { pdfHash?: string },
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
    if (expected.pdfHash !== undefined) {
      if (!row.filePath) return false;
      // A read error rolls the transaction back and the job is retried.
      const bytes = await readFile(row.filePath);
      if (createHash('sha256').update(bytes).digest('hex') !== expected.pdfHash) return false;
    }
    for (const s of sets)
      await writeExtraction(tx, doc.id, s.extractor, s.version, s.pages, { sourceHash: s.sourceHash });
    return true;
  });
}
