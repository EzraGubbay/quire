// Which extractor to run for a document, why a document is skipped, and the small pure helpers the `extract` job
// shares with its enqueue side. DB-free and fs-free.
import { z } from 'zod';
import { PermanentJobError } from '@/core/jobs/queue';
import type { Document } from '@/db/schema';
import { PPTX_EXTRACTOR, PPTX_READER_VERSION } from './pptx';
import type { Extractor } from './store';

/** Job type of the extraction job. */
export const EXTRACT_JOB = 'extract';
/** Version of the baseline that mirrors what the MCP content loader derives from the PDF today. */
export const PDF_V1_VERSION = 1;

export type SkipReason =
  | 'not_pdf_document'
  | 'no_pdf_rendering'
  | 'no_v2_extractor'
  | 'document_gone'
  | 'original_missing'
  | 'pptx_unreadable'
  | 'slide_count_mismatch'
  | 'time_budget';

export type PlanDoc = Pick<Document, 'kind' | 'filePath' | 'pageCount' | 'originalPath'>;
export type ExtractionPlan = { extractor: Extractor; version: number } | { skip: SkipReason; detail: string };

/**
 * The primary extractor for a document, or why there is none.
 *
 * Extension point: pdf-v2 (PDF-native extraction) will replace the `no_v2_extractor` branch below, and will also
 * become the fallback when the PPTX extractor skips at run time. Nothing else needs to change here.
 */
export function planExtraction(doc: PlanDoc): ExtractionPlan {
  if (doc.kind !== 'pdf') return { skip: 'not_pdf_document', detail: doc.kind };
  if (!doc.filePath || !((doc.pageCount ?? 0) >= 1)) {
    return { skip: 'no_pdf_rendering', detail: 'the document has no PDF pages yet' };
  }
  if (doc.originalPath?.toLowerCase().endsWith('.pptx')) {
    return { extractor: PPTX_EXTRACTOR, version: PPTX_READER_VERSION };
  }
  const ext = doc.originalPath?.match(/\.([A-Za-z0-9]{1,8})$/)?.[1]?.toLowerCase();
  return { skip: 'no_v2_extractor', detail: ext ? `original is .${ext}` : 'PDF only' };
}

export const extractDedupeKey = (docId: string, extractor: Extractor, version: number) =>
  `extract:${docId}:${extractor}:${version}`;

/**
 * Payload of an `extract` job. `requestedBy` is the acting login, or 'system' for a job an upload triggered.
 * The handler acts on a document id only: ownership is resolved elsewhere, never assumed here.
 */
export const extractPayload = z.object({
  documentId: z.uuid(),
  force: z.boolean().optional(),
  requestedBy: z.string().min(1).max(200).default('system'),
});
export type ExtractPayload = z.infer<typeof extractPayload>;

/**
 * Thrown when a document cannot be extracted and retrying will not help. A PermanentJobError, so the worker marks
 * the job dead with `last_error = "ExtractionSkipped: <reason>: <detail>"`; `parseSkip` reads that back.
 */
export class ExtractionSkipped extends PermanentJobError {
  readonly reason: SkipReason;
  readonly detail: string;
  constructor(reason: SkipReason, detail = '') {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'ExtractionSkipped';
    this.reason = reason;
    this.detail = detail;
  }
}

const SKIP_RE = /^ExtractionSkipped: ([a-z_]+)(?:: ([\s\S]*))?$/;
/** Inverse of how the worker stores an `ExtractionSkipped`; undefined for any other `last_error`. */
export function parseSkip(
  lastError: string | null | undefined,
): { reason: SkipReason; detail: string } | undefined {
  const m = lastError ? SKIP_RE.exec(lastError) : null;
  return m?.[1] ? { reason: m[1] as SkipReason, detail: m[2] ?? '' } : undefined;
}

const REPLACEMENT = String.fromCharCode(0xfffd);
/** Replace lone surrogates with U+FFFD: Postgres jsonb rejects them. */
export const wellFormed = (s: string): string =>
  s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, REPLACEMENT);
