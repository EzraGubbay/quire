// Wires the `extract` job (core/extraction/job.ts) to the real database, file store and PDF analyzer, and registers
// it with the jobs worker. Registering a handler makes the worker poll the jobs table every couple of seconds.
import { eq } from 'drizzle-orm';
import { writeExtractionsIfCurrent } from '@/core/extraction/commit';
import { createExtractHandler, type ExtractDeps } from '@/core/extraction/job';
import { enqueueDocumentPagesSync } from '@/core/extraction/pages-enqueue';
import { planPages } from '@/core/extraction/pages-store';
import { EXTRACT_JOB } from '@/core/extraction/plan';
import { getExtractionPagesMode } from '@/core/extraction/settings';
import { readExtraction } from '@/core/extraction/store';
import { registerJobHandler } from '@/core/jobs/worker';
import { db } from '@/db/client';
import { documents } from '@/db/schema';
import { readStoredFile, storedFileSize } from '@/lib/files';
import { MAX_ON_THE_FLY_BYTES, SPARSE_CHARS } from '@/lib/mcp/content';
import { openPdfAnalyzer, openPdfV2Reader } from '@/lib/pdf';

export function extractDeps(): ExtractDeps {
  return {
    loadDocument: async (id) => {
      const [row] = await db
        .select({
          id: documents.id,
          kind: documents.kind,
          filePath: documents.filePath,
          pageCount: documents.pageCount,
          originalPath: documents.originalPath,
          fileSize: documents.fileSize,
        })
        .from(documents)
        .where(eq(documents.id, id))
        .limit(1);
      return row;
    },
    readFile: (rel) => readStoredFile(rel),
    // The same analyzer settings the MCP content loader uses, so the baseline is what Claude gets today.
    openPdf: (bytes) => openPdfAnalyzer(bytes, SPARSE_CHARS),
    openPdfV2: (bytes) => openPdfV2Reader(bytes, SPARSE_CHARS),
    readExtraction: (documentId, extractor, version) => readExtraction(db, documentId, extractor, version),
    writeIfCurrent: (doc, sets, expected) =>
      writeExtractionsIfCurrent(db, { read: readStoredFile, size: storedFileSize }, doc, sets, expected),
    // While search and AI chat read the v2 text, fresh rows go straight to document_pages (course documents only).
    onExtracted: async (documentId, requestedBy, userId) => {
      if ((await getExtractionPagesMode(db)) !== 'v2') return;
      if (await planPages(db, documentId, 'v2'))
        await enqueueDocumentPagesSync(db, documentId, 'v2', requestedBy, {
          userId,
          maxQueued: Number.POSITIVE_INFINITY,
        });
    },
    maxPdfBytes: MAX_ON_THE_FLY_BYTES,
    log: (message) => console.warn(message),
  };
}

export function registerExtractionJob(): void {
  registerJobHandler(EXTRACT_JOB, createExtractHandler(extractDeps()));
}
