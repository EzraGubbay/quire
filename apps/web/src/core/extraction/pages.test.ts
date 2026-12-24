import { describe, expect, it } from 'vitest';
import { desiredPages, samePages } from './pages';
import type { ExtractedPage, Extraction } from './store';

const flags = { math: false, picture: false, chart: false, smartArt: false, table: false };
const extraction = (
  pages: (Pick<ExtractedPage, 'pageNo' | 'text'> & Partial<ExtractedPage>)[],
): Extraction => ({
  documentId: 'd',
  extractor: 'pptx-v1',
  version: 1,
  sourceHash: null,
  createdAt: new Date(0),
  pages: pages.map((p) => ({ flags, ...p })),
});
const rows = (...texts: string[]) => texts.map((text, i) => ({ pageNo: i + 1, text }));
// Synthetic Hebrew/English mix (rule: Hebrew only as escapes).
const MIXED = '\u05e9\u05dc\u05d5\u05dd world (\u05d0\u05d1\u05d2) = 3';

describe('desiredPages', () => {
  it('is the upload text when there is no v2 extraction', () => {
    expect(desiredPages(2, rows('a', 'b'))).toEqual(rows('a', 'b'));
  });

  it('takes the v2 text for every page, byte for byte', () => {
    const ex = extraction([
      { pageNo: 1, text: MIXED },
      { pageNo: 2, text: 'two  \n v2' },
    ]);
    expect(desiredPages(2, rows('a', 'b'), ex)).toEqual(rows(MIXED, 'two  \n v2'));
  });

  it('keeps the upload text of a blank v2 page, flagged as a figure or not', () => {
    const ex = extraction([
      { pageNo: 1, text: '  \n ' },
      { pageNo: 2, text: '', flags: { ...flags, picture: true } },
    ]);
    expect(desiredPages(2, rows('a', 'b'), ex)).toEqual(rows('a', 'b'));
  });

  it('covers exactly pages 1 to pageCount', () => {
    const ex = extraction([
      { pageNo: 1, text: 'one' },
      { pageNo: 2, text: '' },
    ]);
    // No upload row for page 2: it is empty. Upload rows past the page count go.
    expect(
      desiredPages(
        2,
        [
          { pageNo: 1, text: 'a' },
          { pageNo: 3, text: 'c' },
        ],
        ex,
      ),
    ).toEqual(rows('one', ''));
  });
});

describe('samePages', () => {
  it('compares page numbers and text, in any order', () => {
    expect(samePages(rows('a', 'b'), [...rows('a', 'b')].reverse())).toBe(true);
    expect(samePages(rows('a', 'b'), rows('a'))).toBe(false);
    expect(samePages(rows('a'), rows('a '))).toBe(false);
    expect(samePages(rows('a'), [{ pageNo: 2, text: 'a' }])).toBe(false);
  });
});
