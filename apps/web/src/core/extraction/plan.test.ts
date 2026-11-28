import { describe, expect, it } from 'vitest';
import { PermanentJobError } from '@/core/jobs/queue';
import {
  ExtractionSkipped,
  extractDedupeKey,
  extractPayload,
  parseSkip,
  planExtraction,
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
  it('skips other originals and PDF-only documents until pdf-v2 exists', () => {
    for (const ext of ['key', 'odp', 'ppt']) {
      expect(planExtraction(doc({ originalPath: `p/d.original.${ext}` }))).toEqual({
        skip: 'no_v2_extractor',
        detail: `original is .${ext}`,
      });
    }
    expect(planExtraction(doc({ originalPath: null }))).toEqual({
      skip: 'no_v2_extractor',
      detail: 'PDF only',
    });
  });
  it('skips documents without a PDF rendering', () => {
    for (const over of [{ filePath: null }, { pageCount: null }, { pageCount: 0 }]) {
      expect(planExtraction(doc(over))).toMatchObject({ skip: 'no_pdf_rendering' });
    }
  });
  it('skips non-PDF documents', () => {
    expect(planExtraction(doc({ kind: 'markdown' }))).toEqual({
      skip: 'not_pdf_document',
      detail: 'markdown',
    });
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
