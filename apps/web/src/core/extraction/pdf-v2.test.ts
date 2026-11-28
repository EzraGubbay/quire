import { describe, expect, it } from 'vitest';
import { PDF_V2_EXTRACTOR, PDF_V2_VERSION, pdfV2Pages } from './pdf-v2';
import { body, deck, line, page } from './pdf-v2.fixtures';

describe('pdfV2Pages basics', () => {
  it('names itself and starts at version 1', () => {
    expect(PDF_V2_EXTRACTOR).toBe('pdf-v2');
    expect(PDF_V2_VERSION).toBe(1);
  });

  it('is the identity on a clean 10-page document', () => {
    const { pages, stats } = pdfV2Pages(deck(10));
    expect(pages.map((p) => p.text)).toEqual(Array.from({ length: 10 }, (_, i) => `Body ${i + 1}`));
    expect(pages.map((p) => p.pageNo)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(pages.every((p) => !p.flags.picture && !p.flags.math)).toBe(true);
    expect(stats).toEqual({ running: 0, diagrams: 0, footnotes: 0, repeatedFigures: 0 });
  });

  it('passes a page without lines through as its layout text', () => {
    const rotated = { ...page(1, []), text: '  sideways text \n second ', lines: undefined };
    expect(pdfV2Pages([rotated]).pages[0]?.text).toBe('sideways text \n second');
  });

  it('carries the math flag and an empty document', () => {
    expect(pdfV2Pages([page(1, [body('x')], { math: true })]).pages[0]?.flags.math).toBe(true);
    expect(pdfV2Pages([])).toEqual({
      pages: [],
      stats: { running: 0, diagrams: 0, footnotes: 0, repeatedFigures: 0 },
    });
  });

  it('keeps a line list in order', () => {
    const p = page(1, [line('first', 700), line('second', 600)]);
    expect(pdfV2Pages([p]).pages[0]?.text).toBe('first\nsecond');
  });
});
