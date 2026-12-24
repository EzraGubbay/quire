// Pure rules for the extraction preview: per-page statistics, v1-versus-v2 comparison and the one status a deck
// shows. DB-free; the read-only loaders in `lib/extraction-preview.ts` feed it.
import { type ExtractionPlan, parseSkip, type SkipReason } from './plan';
import { MATH_PLACEHOLDER } from './pptx';
import type { ExtractedPage, PageFlags } from './store';

export interface PageStats {
  chars: number;
  lines: number;
  /** How many `[math]` placeholders the text holds: equations the reader could not linearize. */
  math: number;
  flags: Partial<PageFlags>;
}

export function pageStats(text: string, flags: Partial<PageFlags> = {}): PageStats {
  return {
    chars: Array.from(text).length,
    lines: text === '' ? 0 : text.split('\n').length,
    math: text.split(MATH_PLACEHOLDER).length - 1,
    flags,
  };
}

/** NFC, runs of whitespace collapsed to one space, trimmed: what "the same text" means when comparing. */
export const normalizeForCompare = (s: string): string => s.normalize('NFC').replace(/\s+/g, ' ').trim();

export interface ComparableSide {
  text: string;
  flags?: Partial<PageFlags>;
}

export interface ComparedPage {
  pageNo: number;
  v1?: ComparableSide & { stats: PageStats };
  v2?: ComparableSide & { stats: PageStats; title?: string };
  /** True when a side is missing or the normalized texts differ. */
  differs: boolean;
}

/** One row per page 1..pageCount. */
export function comparePages(input: {
  pageCount: number;
  v1: ReadonlyMap<number, ComparableSide>;
  v2: readonly ExtractedPage[];
}): ComparedPage[] {
  const v2ByPage = new Map(input.v2.map((p) => [p.pageNo, p]));
  const rows: ComparedPage[] = [];
  for (let pageNo = 1; pageNo <= input.pageCount; pageNo++) {
    const a = input.v1.get(pageNo);
    const b = v2ByPage.get(pageNo);
    const row: ComparedPage = {
      pageNo,
      differs: !a || !b || normalizeForCompare(a.text) !== normalizeForCompare(b.text),
    };
    if (a) row.v1 = { ...a, stats: pageStats(a.text, a.flags) };
    if (b) {
      row.v2 = { text: b.text, flags: b.flags, stats: pageStats(b.text, b.flags) };
      if (b.title) row.v2.title = b.title;
    }
    rows.push(row);
  }
  return rows;
}

export type ExtractionState =
  | 'not_eligible'
  | 'not_extracted'
  | 'queued'
  | 'running'
  | 'retrying'
  | 'done'
  | 'stale'
  | 'skipped'
  | 'failed'
  | 'cancelled';

export interface ExtractionStatus {
  state: ExtractionState;
  /** Machine reason for `skipped` and `not_eligible`, and the pptx-v1 skip behind a pdf-v2 fallback. */
  reason?: SkipReason;
  /** Human detail: the skip detail, or the last error of a failed or retrying job. */
  detail?: string;
  /** Version of the stored v2 rows, when there are any. */
  version?: number;
  /** The rows were written from a different file than the document holds now. */
  sourceChanged: boolean;
  attempt?: number;
  maxAttempts?: number;
}

export interface StatusJob {
  status: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
}

const CANCELLED_PREFIX = 'Cancelled:';

export function extractionStatus(input: {
  plan: ExtractionPlan;
  job?: StatusJob;
  /** The highest stored version of the primary extractor. */
  extraction?: { version: number; sourceHash: string | null };
  contentHash: string | null;
  /** The pptx-v1 skip behind a pdf-v2 fallback (`pptxFallback`); `plan` and `extraction` are then pdf-v2's. */
  fallbackFrom?: SkipReason;
}): ExtractionStatus {
  const { plan, job, extraction, contentHash } = input;
  const sourceChanged =
    !!extraction &&
    extraction.sourceHash !== null &&
    contentHash !== null &&
    extraction.sourceHash !== contentHash;
  const base = { sourceChanged, ...(extraction ? { version: extraction.version } : {}) };
  if ('skip' in plan) return { ...base, state: 'not_eligible', reason: plan.skip, detail: plan.detail };

  if (job?.status === 'queued' || job?.status === 'running') return { ...base, state: job.status };
  if (job?.status === 'failed') {
    return {
      ...base,
      state: 'retrying',
      attempt: job.attempts,
      maxAttempts: job.maxAttempts,
      ...(job.lastError ? { detail: job.lastError } : {}),
    };
  }
  if (job?.status === 'dead') {
    const skip = parseSkip(job.lastError);
    if (skip) {
      // pptx-v1 could not read the deck, but the job read the PDF with pdf-v2: the caller passes those rows.
      if (input.fallbackFrom === skip.reason && extraction) {
        const state = extraction.version < plan.version ? 'stale' : 'done';
        return { ...base, state, reason: skip.reason, detail: 'read from the PDF rendering instead' };
      }
      return { ...base, state: 'skipped', reason: skip.reason, detail: skip.detail };
    }
    if (job.lastError?.startsWith(CANCELLED_PREFIX)) {
      if (!extraction) return { ...base, state: 'cancelled', detail: job.lastError };
    } else {
      return { ...base, state: 'failed', ...(job.lastError ? { detail: job.lastError } : {}) };
    }
  }
  if (!extraction) return { ...base, state: 'not_extracted' };
  return { ...base, state: extraction.version < plan.version ? 'stale' : 'done' };
}
