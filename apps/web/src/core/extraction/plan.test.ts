import { describe, expect, it } from 'vitest';
import { PermanentJobError } from '@/core/jobs/queue';
import { PDF_V2_VERSION } from './pdf-v2';
import {
  comparableContentHash,
  ExtractionSkipped,
  extractDedupeKey,
  extractPayload,
  parseSkip,
  planExtraction,
  pptxFallback,
  wellFormed,
} from './plan';
import { PPTX_READER_VERSION } from './pptx';

const doc = (over: Record<string, unknown> = {}) => ({
  kind: 'pdf' as const,
  filePath: 'p/d.pdf',
  pageCount: 3,
  originalPath: 'p/d.original.pptx',
  ...over,
});

describe('planExtraction', () => {
  it('chooses pptx-v1 at the current reader version, whatever the case of the extension', () => {
    expect(planExtraction(doc())).toEqual({ extractor: 'pptx-v1', version: PPTX_READER_VERSION });
    expect(planExtraction(doc({ originalPath: 'p/d.original.PPTX' }))).toEqual({
      extractor: 'pptx-v1',
      version: PPTX_READER_VERSION,
    });
  });
  it('chooses pdf-v2 for a PDF-only deck and for any original that is not a PPTX', () => {
    for (const originalPath of [null, 'p/d.original.key', 'p/d.original.odp', 'p/d.original.ppt']) {
      expect(planExtraction(doc({ originalPath }))).toEqual({ extractor: 'pdf-v2', version: PDF_V2_VERSION });
    }
  });
  it('skips documents without a PDF rendering', () => {
    for (const over of [{ filePath: null }, { pageCount: null }, { pageCount: 0 }]) {
      expect(planExtraction(doc(over))).toMatchObject({ skip: 'no_pdf_rendering' });
    }
  });
  it('skips a PDF-only document that has no pages yet as no_pdf_rendering', () => {
    expect(planExtraction(doc({ originalPath: null, filePath: null }))).toMatchObject({
      skip: 'no_pdf_rendering',
    });
  });
  it('skips non-PDF documents', () => {
    expect(planExtraction(doc({ kind: 'markdown' }))).toEqual({
      skip: 'not_pdf_document',
      detail: 'markdown',
    });
  });
});

describe('comparableContentHash', () => {
  it('is the content hash, except for pdf-v2 on a deck whose hash is of the original', () => {
    expect(
      comparableContentHash({ contentHash: 'h', originalPath: 'p/d.original.odp' }, 'pdf-v2'),
    ).toBeNull();
    expect(comparableContentHash({ contentHash: 'h', originalPath: null }, 'pdf-v2')).toBe('h');
    expect(comparableContentHash({ contentHash: 'h', originalPath: 'p/d.original.pptx' }, 'pptx-v1')).toBe(
      'h',
    );
    expect(comparableContentHash({ contentHash: null, originalPath: null }, 'pdf-v2')).toBeNull();
  });
});

describe('job identity', () => {
  it('builds the dedupe key from document, extractor and version', () => {
    expect(extractDedupeKey('abc', 'pptx-v1', 2)).toBe('extract:abc:pptx-v1:2');
  });
  it('defaults requestedBy to system and rejects a bad payload', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(extractPayload.parse({ documentId: id })).toEqual({ documentId: id, requestedBy: 'system' });
    expect(extractPayload.parse({ documentId: id, requestedBy: 'owner', force: true })).toMatchObject({
      requestedBy: 'owner',
      force: true,
    });
    expect(extractPayload.safeParse({ documentId: 'nope' }).success).toBe(false);
  });
});

describe('ExtractionSkipped', () => {
  it('is a permanent job error named ExtractionSkipped', () => {
    const e = new ExtractionSkipped('slide_count_mismatch', 'visible 2, PDF pages 3');
    expect(e).toBeInstanceOf(PermanentJobError);
    expect(e.name).toBe('ExtractionSkipped');
    expect(e.message).toBe('slide_count_mismatch: visible 2, PDF pages 3');
  });
  it('round-trips through the worker last_error format', () => {
    const e = new ExtractionSkipped('pptx_unreadable', 'not_zip');
    expect(parseSkip(`${e.name}: ${e.message}`)).toEqual({ reason: 'pptx_unreadable', detail: 'not_zip' });
    expect(parseSkip('ExtractionSkipped: document_gone')).toEqual({ reason: 'document_gone', detail: '' });
  });
  it('ignores other errors', () => {
    expect(parseSkip('Error: boom')).toBeUndefined();
    expect(parseSkip('Cancelled: by the owner')).toBeUndefined();
    expect(parseSkip(null)).toBeUndefined();
  });
});

describe('pptxFallback', () => {
  const plan = { extractor: 'pptx-v1' as const, version: PPTX_READER_VERSION };
  const job = (over: Record<string, unknown> = {}) => ({
    dedupeKey: `extract:d1:pptx-v1:${PPTX_READER_VERSION}`,
    status: 'dead',
    lastError: 'ExtractionSkipped: slide_count_mismatch: visible 2, PDF pages 3',
    ...over,
  });

  it('names the pptx-v1 skip of a dead job at the current reader version', () => {
    for (const reason of ['slide_count_mismatch', 'pptx_unreadable', 'original_missing']) {
      expect(pptxFallback('d1', plan, job({ lastError: `ExtractionSkipped: ${reason}` }))).toBe(reason);
    }
    expect(pptxFallback('d1', plan, job())).toBe('slide_count_mismatch');
  });

  it('is undefined for any other job', () => {
    for (const over of [
      { lastError: 'ExtractionSkipped: time_budget: over 600 s' },
      { lastError: 'ExtractionSkipped: pdf_too_large: 30 MiB' },
      { lastError: 'Cancelled: by someone' },
      { lastError: null },
      { status: 'done' },
      { status: 'queued' },
      { status: 'failed' },
      { dedupeKey: `extract:d1:pptx-v1:${PPTX_READER_VERSION - 1}` },
      { dedupeKey: `extract:other:pptx-v1:${PPTX_READER_VERSION}` },
      { dedupeKey: null },
    ]) {
      expect(pptxFallback('d1', plan, job(over))).toBeUndefined();
    }
    expect(pptxFallback('d1', plan, undefined)).toBeUndefined();
  });

  it('applies to a pptx-v1 plan only', () => {
    expect(pptxFallback('d1', { extractor: 'pdf-v2', version: PDF_V2_VERSION }, job())).toBeUndefined();
    expect(pptxFallback('d1', { skip: 'no_pdf_rendering', detail: '' }, job())).toBeUndefined();
  });
});

describe('wellFormed', () => {
  const hi = String.fromCharCode(0xd800);
  const lo = String.fromCharCode(0xdc00);
  const bad = String.fromCharCode(0xfffd);
  it('replaces lone surrogates and keeps pairs and plain text', () => {
    expect(wellFormed(`a${hi}b`)).toBe(`a${bad}b`);
    expect(wellFormed(`a${lo}b`)).toBe(`a${bad}b`);
    expect(wellFormed(`x${hi}${lo}y`)).toBe(`x${hi}${lo}y`);
    expect(wellFormed('plain שלום')).toBe('plain שלום');
  });
});
