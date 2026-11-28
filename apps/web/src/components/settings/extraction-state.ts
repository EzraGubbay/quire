import type { ExtractionState, ExtractionStatus } from '@/core/extraction/compare';

export const STATE_LABEL: Record<ExtractionState, string> = {
  not_eligible: 'Not eligible',
  not_extracted: 'Not extracted',
  queued: 'Queued',
  running: 'Running',
  retrying: 'Retrying',
  done: 'Done',
  stale: 'Out of date',
  skipped: 'Skipped',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/** Display order of the states in the Settings summary: what needs attention first. */
export const STATE_ORDER: ExtractionState[] = [
  'failed',
  'skipped',
  'retrying',
  'running',
  'queued',
  'stale',
  'not_extracted',
  'cancelled',
  'not_eligible',
  'done',
];

const REASON_LABEL: Record<string, string> = {
  not_pdf_document: 'not a PDF document',
  no_pdf_rendering: 'no PDF rendering yet',
  no_v2_extractor: 'no new extractor for this file type',
  document_gone: 'the document was deleted',
  original_missing: 'the original file is missing',
  pptx_unreadable: 'the PowerPoint file could not be read',
  slide_count_mismatch: 'slide count differs from the PDF page count',
  pdf_too_large: 'the PDF is too large for background extraction',
  time_budget: 'ran out of time',
};

/** One line of explanation under a status: the reason, its detail, or the retry count. */
export function statusNote(status: ExtractionStatus): string | undefined {
  const parts: string[] = [];
  if (status.reason) parts.push(REASON_LABEL[status.reason] ?? status.reason);
  if (status.detail && status.state !== 'cancelled') parts.push(status.detail);
  if (status.state === 'retrying' && status.attempt !== undefined) {
    parts.unshift(`attempt ${status.attempt} of ${status.maxAttempts}`);
  }
  return parts.length > 0 ? parts.join(': ') : undefined;
}
