// Which extractor to run for a document, why a document is skipped, and the small pure helpers the `extract` job
// shares with its enqueue side. DB-free and fs-free.
import { z } from 'zod';
import { PermanentJobError } from '@/core/jobs/queue';
import type { Document } from '@/db/schema';
import { PDF_V2_EXTRACTOR, PDF_V2_VERSION } from './pdf-v2';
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
  | 'pdf_too_large'
  | 'time_budget';

export type PlanDoc = Pick<Document, 'kind' | 'filePath' | 'pageCount' | 'originalPath'>;
export type ExtractionPlan = { extractor: Extractor; version: number } | { skip: SkipReason; detail: string };

/**
 * The primary extractor for a document, or why there is none: a `.pptx` original is read by pptx-v1, every other
 * document that has a PDF (a PDF-only deck, a `.key` or `.odp` original) by pdf-v2. `no_v2_extractor` is no
 * longer produced here but stays in `SkipReason`: jobs that died with it before pdf-v2 existed still name it.
 */
export function planExtraction(doc: PlanDoc): ExtractionPlan {
  if (doc.kind !== 'pdf') return { skip: 'not_pdf_document', detail: doc.kind };
  if (!doc.filePath || !((doc.pageCount ?? 0) >= 1)) {
    return { skip: 'no_pdf_rendering', detail: 'the document has no PDF pages yet' };
  }
  if (doc.originalPath?.toLowerCase().endsWith('.pptx')) {
    return { extractor: PPTX_EXTRACTOR, version: PPTX_READER_VERSION };
  }
  return { extractor: PDF_V2_EXTRACTOR, version: PDF_V2_VERSION };
}

/**
 * The document hash to compare an extraction's `sourceHash` with, or null when they hash different bytes.
 * `content_hash` is the hash of the original for a deck that has one, but pdf-v2 reads the PDF rendering: for such
 * a deck the two never match, so the freshness check cannot use it.
 */
export function comparableContentHash(
  doc: { contentHash: string | null; originalPath: string | null },
  extractor: Extractor,
): string | null {
  return extractor === PDF_V2_EXTRACTOR && doc.originalPath ? null : doc.contentHash;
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

/** Run-time pptx-v1 skips after which the job reads the PDF rendering with pdf-v2 instead. */
export const PPTX_FALLBACK_REASONS: readonly SkipReason[] = [
  'slide_count_mismatch',
  'pptx_unreadable',
  'original_missing',
];

/**
 * The pptx-v1 skip behind a pdf-v2 fallback, or undefined. The record is the document's newest extract job: dead,
 * for the plan's exact pptx-v1 version (its dedupe key), with a fallback reason. A reader version bump changes the
 * key, so the deck is tried with pptx-v1 again.
 */
export function pptxFallback(
  docId: string,
  plan: ExtractionPlan,
  job: { dedupeKey: string | null; status: string; lastError: string | null } | undefined,
): SkipReason | undefined {
  if (!('extractor' in plan) || plan.extractor !== PPTX_EXTRACTOR) return undefined;
  if (job?.status !== 'dead' || job.dedupeKey !== extractDedupeKey(docId, plan.extractor, plan.version)) {
    return undefined;
  }
  const reason = parseSkip(job.lastError)?.reason;
  return reason && PPTX_FALLBACK_REASONS.includes(reason) ? reason : undefined;
}

const REPLACEMENT = String.fromCharCode(0xfffd);
/** Replace lone surrogates with U+FFFD: Postgres jsonb rejects them. */
export const wellFormed = (s: string): string =>
  s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, REPLACEMENT);
