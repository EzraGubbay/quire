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

// Running headers and footers, on 10-page documents (body size 10, A4).
describe('pdfV2Pages: running headers and footers', () => {
  const texts = (pages: ReturnType<typeof deck>) => pdfV2Pages(pages).pages.map((p) => p.text);
  const withLine = (n: number, make: (pageNo: number) => ReturnType<typeof line> | undefined) =>
    deck(n, (no) => {
      const l = make(no);
      return l ? [l] : [];
    });

  it('P1: a footer on every page stays on the first page only', () => {
    const t = texts(withLine(10, () => line('Algorithms · Lecture 3', 20)));
    expect(t[0]).toBe('Body 1\nAlgorithms · Lecture 3');
    for (let i = 1; i < 10; i++) expect(t[i]).toBe(`Body ${i + 1}`);
  });

  it('P2: page numbers are stripped everywhere, whatever side they sit on', () => {
    const t = texts(withLine(10, (n) => line(String(n), 20, { x0: n % 2 ? 72 : 520 })));
    expect(t).toEqual(Array.from({ length: 10 }, (_, i) => `Body ${i + 1}`));
  });

  it('P3: "Page 3 of 10" style numbers are stripped everywhere', () => {
    const t = texts(withLine(10, (n) => line(`Page ${n} of 10`, 20)));
    expect(t).toEqual(Array.from({ length: 10 }, (_, i) => `Body ${i + 1}`));
  });

  it('P4: a header with a point of baseline jitter is kept on page 1 and stripped on the others', () => {
    const t = texts(withLine(10, (n) => line('Chapter 2: Sorting', 815 + (n % 3) - 1, { fs: 9 })));
    expect(t[0]).toBe('Body 1\nChapter 2: Sorting');
    for (let i = 1; i < 10; i++) expect(t[i]).toBe(`Body ${i + 1}`);
  });

  it('P5: a header missing on page 1 is kept on its first page, page 2', () => {
    const t = texts(withLine(10, (n) => (n === 1 ? undefined : line('Chapter 2: Sorting', 815, { fs: 9 }))));
    expect(t[0]).toBe('Body 1');
    expect(t[1]).toBe('Body 2\nChapter 2: Sorting');
    for (let i = 2; i < 10; i++) expect(t[i]).toBe(`Body ${i + 1}`);
  });

  it('P6: roman page numbers are stripped', () => {
    const roman = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];
    const t = texts(withLine(10, (n) => line(roman[n - 1] as string, 20)));
    expect(t).toEqual(Array.from({ length: 10 }, (_, i) => `Body ${i + 1}`));
  });

  it('counts the stripped lines', () => {
    const { stats } = pdfV2Pages(withLine(10, (n) => line(String(n), 20)));
    expect(stats.running).toBe(10);
  });

  it('N1: a body heading in the top zone on 2 of 10 pages is kept', () => {
    const t = texts(withLine(10, (n) => (n === 3 || n === 7 ? line('Example', 800) : undefined)));
    expect(t[2]).toBe('Body 3\nExample');
    expect(t[6]).toBe('Body 7\nExample');
  });

  it('N2: a slide title (bigger than body text) in the top zone on 8 of 10 pages is kept', () => {
    const t = texts(withLine(10, (n) => (n <= 8 ? line('Sorting', 800, { fs: 16 }) : undefined)));
    for (let i = 0; i < 8; i++) expect(t[i]).toBe(`Body ${i + 1}\nSorting`);
  });

  it('N3: the same text in the middle of the page on 6 of 10 pages is kept', () => {
    const t = texts(withLine(10, (n) => (n <= 6 ? line('Example', 400) : undefined)));
    for (let i = 0; i < 6; i++) expect(t[i]).toBe(`Body ${i + 1}\nExample`);
  });

  it('N4: a footer on 4 of 10 pages is kept (below half)', () => {
    const t = texts(withLine(10, (n) => (n <= 4 ? line('Draft notes', 20) : undefined)));
    for (let i = 0; i < 4; i++) expect(t[i]).toBe(`Body ${i + 1}\nDraft notes`);
  });

  it('N5: on a 3-page document a line on 2 pages is kept', () => {
    const t = texts(withLine(3, (n) => (n <= 2 ? line('Draft notes', 20) : undefined)));
    expect(t[0]).toBe('Body 1\nDraft notes');
    expect(t[1]).toBe('Body 2\nDraft notes');
  });

  it('N6: different footer texts on each page are all kept', () => {
    const words = [
      'alpha',
      'bravo',
      'charlie',
      'delta',
      'echo',
      'foxtrot',
      'golf',
      'hotel',
      'india',
      'juliet',
    ];
    const t = texts(withLine(10, (n) => line(words[n - 1] as string, 20)));
    expect(t[4]).toBe('Body 5\necho');
    expect(pdfV2Pages(withLine(10, (n) => line(words[n - 1] as string, 20))).stats.running).toBe(0);
  });

  it('N7: a page whose only line is the footer ends up empty, and the others are fine', () => {
    const pages = deck(10, () => [line('Course name', 20)]);
    pages[4] = page(5, [line('Course name', 20)]);
    const t = texts(pages);
    expect(t[4]).toBe('');
    expect(t[5]).toBe('Body 6');
  });

  it('strips at most three lines per zone per page, outermost first', () => {
    const pages = deck(10, () => [line('one', 10), line('two', 20), line('three', 30), line('four', 40)]);
    const t = texts(pages);
    expect(t[1]).toBe('Body 2\nfour');
  });
});
