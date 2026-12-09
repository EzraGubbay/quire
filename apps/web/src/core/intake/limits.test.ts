import { describe, expect, it } from 'vitest';
import * as shim from '@/lib/upload-limits';
import { DECK_EXT, MAX_MARKDOWN_UPLOAD_BYTES, MAX_UPLOAD_BYTES, UPLOAD_LIMITS } from './limits';

describe('upload limits', () => {
  it('pins the canonical values', () => {
    expect(UPLOAD_LIMITS.pdfMaxBytes).toBe(104857600);
    expect(UPLOAD_LIMITS.markdownMaxBytes).toBe(2097152);
    expect(MAX_UPLOAD_BYTES).toBe(UPLOAD_LIMITS.pdfMaxBytes);
    expect(MAX_MARKDOWN_UPLOAD_BYTES).toBe(UPLOAD_LIMITS.markdownMaxBytes);
  });

  it('lib/upload-limits re-exports the same values', () => {
    expect(shim.MAX_UPLOAD_BYTES).toBe(MAX_UPLOAD_BYTES);
    expect(shim.MAX_MARKDOWN_UPLOAD_BYTES).toBe(MAX_MARKDOWN_UPLOAD_BYTES);
    expect(shim.DECK_EXT).toBe(DECK_EXT);
  });

  it('DECK_EXT accepts deck formats and rejects markdown', () => {
    for (const n of ['a.pdf', 'a.ppt', 'a.pptx', 'a.key', 'a.odp']) expect(DECK_EXT.test(n)).toBe(true);
    expect(DECK_EXT.test('a.md')).toBe(false);
  });
});
