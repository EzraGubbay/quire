import { describe, expect, it } from 'vitest';
import { layoutPage, type PdfTextItem } from '@/lib/pdf-layout';
import { PDF_V2_EXTRACTOR, PDF_V2_VERSION, type PdfLine, pdfV2Pages } from './pdf-v2';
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

  it('keeps a body-sized "Part I ... Part X" heading at the top of every page', () => {
    const roman = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];
    const t = texts(withLine(10, (n) => line(`Part ${roman[n - 1]}`, 815)));
    for (let i = 0; i < 10; i++) expect(t[i]).toContain(`Part ${roman[i]}`);
  });

  it('strips a small roman running number that follows the page number', () => {
    const roman = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];
    const t = texts(
      deck(10, (n) => [
        line('A long body line of ordinary text on this page, set at body size.', 500),
        line(`Preface ${roman[n - 1]}`, 20, { fs: 8 }),
      ]),
    );
    expect(t[0]).toContain('Preface i');
    for (let i = 1; i < 10; i++) expect(t[i]).not.toContain('Preface');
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

  it('N8: "Example N" body headings with a varying number are kept on every page', () => {
    const t = texts(withLine(10, (n) => line(`Example ${n}`, 800)));
    for (let i = 0; i < 10; i++) expect(t[i]).toBe(`Body ${i + 1}\nExample ${i + 1}`);
    expect(texts(withLine(10, (n) => line(`Theorem ${n}.1`, 800)))[4]).toBe('Body 5\nTheorem 5.1');
  });

  it('N9: one body-sized "Exercise N" per page, inside the head zone, is kept', () => {
    const t = texts(withLine(10, (n) => line(`Exercise ${n}`, 760)));
    for (let i = 0; i < 10; i++) expect(t[i]).toBe(`Body ${i + 1}\nExercise ${i + 1}`);
  });

  it('strips a small running head whose number follows the page number (Algorithms | N)', () => {
    const pages = deck(10, (n) => [
      body('Ordinary body text that makes size ten the dominant size.', 500),
      line(`Algorithms | ${n}`, 815, { fs: 8 }),
    ]);
    const t = texts(pages);
    expect(t[0]).toBe('Body 1\nOrdinary body text that makes size ten the dominant size.\nAlgorithms | 1');
    for (let i = 1; i < 10; i++)
      expect(t[i]).toBe(`Body ${i + 1}\nOrdinary body text that makes size ten the dominant size.`);
  });

  it('keeps a small line whose number does not follow the page number', () => {
    const pages = deck(10, (n) => [
      body('Ordinary body text that makes size ten the dominant size.', 500),
      line(`Chapter ${Math.ceil(n / 3)}`, 815, { fs: 8 }),
    ]);
    expect(texts(pages)[4]).toContain('Chapter 2');
  });

  it('strips at most three lines per zone per page, outermost first', () => {
    const pages = deck(10, () => [line('one', 10), line('two', 20), line('three', 30), line('four', 40)]);
    const t = texts(pages);
    expect(t[1]).toBe('Body 2\nfour');
  });
});

describe('pdfV2Pages: the figure flag ignores repeated pictures', () => {
  const BACKGROUND = { key: 'img:1000x700:bg', area: 595 * 842 };
  const LOGO = { key: 'img:60x40:logo', area: 60 * 40 };
  const FIGURE = { key: 'img:400x300:fig', area: 200 * 150 };
  const flags = (pages: ReturnType<typeof deck>) =>
    pdfV2Pages(pages).pages.flatMap((p) => (p.flags.picture ? [p.pageNo] : []));

  it('F1: a background on every page does not flag; a unique figure on page 4 does', () => {
    const pages = deck(
      10,
      () => [],
      (n) => [BACKGROUND, ...(n === 4 ? [FIGURE] : [])],
    );
    const result = pdfV2Pages(pages);
    expect(flags(pages)).toEqual([4]);
    expect(result.stats.repeatedFigures).toBe(1);
  });

  it('F2: a small logo on every page does not flag', () => {
    expect(
      flags(
        deck(
          10,
          () => [],
          () => [{ key: 'img:600x400:logo', area: 600 * 400 }],
        ),
      ),
    ).toEqual([]);
  });

  it('F3: the same figure on pages 4-6 (a progressive build) flags all three', () => {
    const pages = deck(
      10,
      () => [],
      (n) => (n >= 4 && n <= 6 ? [FIGURE] : []),
    );
    expect(flags(pages)).toEqual([4, 5, 6]);
    expect(pdfV2Pages(pages).stats.repeatedFigures).toBe(0);
  });

  it('F4: on a 2-page document the same picture on both pages flags both (below three pages)', () => {
    const pages = deck(
      2,
      () => [],
      () => [FIGURE],
    );
    expect(flags(pages)).toEqual([1, 2]);
  });

  it('F5: a sparse page with a big unique image is flagged (v1 skipped sparse pages)', () => {
    const pages = deck(
      10,
      () => [],
      (n) => (n === 2 ? [{ key: 'img:800x800:big', area: 300 * 300 }] : [LOGO]),
    );
    expect(flags(pages)).toEqual([2]);
  });

  it('a placement below the 2% share does not flag, and a zero-size page does not divide by zero', () => {
    const small = page(1, [body('x')], { placements: [{ key: 'k', area: 100 }] });
    const flat = page(2, [body('y')], { width: 0, height: 0, placements: [{ key: 'k2', area: 100 }] });
    expect(pdfV2Pages([small, flat]).pages.map((p) => p.flags.picture)).toEqual([false, false]);
  });
});

// Diagram labels. The lines come from the real layout v2 on hand-built items, so the segments are the real ones.
describe('pdfV2Pages: scattered diagram labels', () => {
  const item = (str: string, x: number, y: number, rtl = false): PdfTextItem => ({
    str,
    rtl,
    x,
    y,
    width: Array.from(str).length * 5,
    fontSize: 10,
    fontName: rtl ? 'hebrew' : 'latin',
    eol: false,
  });
  const linesOf = (items: PdfTextItem[]): PdfLine[] => {
    // pdf.js ends a text item at a line break (hasEOL): mark the last item of every row.
    const rows = items.map((it, i) => ({ ...it, eol: items[i + 1]?.y !== it.y }));
    const laid = layoutPage(rows, { version: 2, lines: true }).lines;
    if (!laid) throw new Error('no lines');
    return laid;
  };
  const run = (items: PdfTextItem[]) => pdfV2Pages([page(1, linesOf(items))]);

  it('D1: a binary tree becomes one line, and the page counts as a figure', () => {
    const result = run([
      item('8', 200, 700),
      item('3', 150, 680),
      item('10', 250, 680),
      item('1', 120, 660),
      item('6', 180, 660),
      item('14', 260, 660),
    ]);
    expect(result.pages[0]?.text).toBe('[diagram labels: 8, 3, 10, 1, 6, 14]');
    expect(result.pages[0]?.flags.picture).toBe(true);
    expect(result.stats.diagrams).toBe(1);
  });

  it('D2: unaligned graph nodes are collapsed', () => {
    const text = run([
      item('A', 100, 700),
      item('B', 250, 700),
      item('C', 175, 680),
      item('D', 100, 660),
      item('E', 250, 660),
    ]).pages[0]?.text;
    expect(text).toBe('[diagram labels: A, B, C, D, E]');
  });

  it('D3: a 3x3 numeric table with aligned columns is unchanged', () => {
    const items = [700, 680, 660].flatMap((y, r) =>
      [100, 200, 300].map((x, c) => item(String(r * 3 + c + 1), x, y)),
    );
    const lines = linesOf(items);
    expect(lines.every((l) => (l.segments?.length ?? 0) === 3)).toBe(true);
    expect(pdfV2Pages([page(1, lines)]).pages[0]?.text).toBe(lines.map((l) => l.text).join('\n'));
    expect(pdfV2Pages([page(1, lines)]).stats.diagrams).toBe(0);
  });

  it('D4: a vertical list of short words is unchanged', () => {
    const lines = linesOf([
      item('C', 72, 700),
      item('C++', 72, 680),
      item('Java', 72, 660),
      item('Go', 72, 640),
    ]);
    expect(pdfV2Pages([page(1, lines)]).pages[0]?.text).toBe('C\nC++\nJava\nGo');
  });

  it('D5: prose lines are unchanged', () => {
    const lines = [
      line('Quicksort picks a pivot and partitions.', 700),
      line('Then it recurses on both halves.', 680),
      line('The expected cost is n log n.', 660),
    ];
    expect(pdfV2Pages([page(1, lines)]).pages[0]?.text).toBe(lines.map((l) => l.text).join('\n'));
  });

  it('D6: only two label lines are unchanged', () => {
    const lines = linesOf([item('8', 200, 700), item('3', 150, 680), item('10', 250, 680)]);
    expect(pdfV2Pages([page(1, lines)]).pages[0]?.text).toBe('8\n3 10');
  });

  it('D7: labels far apart vertically are unchanged', () => {
    const lines = linesOf([
      item('8', 200, 700),
      item('3', 150, 600),
      item('10', 250, 600),
      item('1', 120, 500),
      item('6', 180, 500),
    ]);
    expect(pdfV2Pages([page(1, lines)]).stats.diagrams).toBe(0);
  });

  it('D8: Hebrew-page labels are collapsed in segment order (right to left)', () => {
    const lines = linesOf([
      item('\u05D0', 200, 700, true),
      item('\u05D1', 250, 680, true),
      item('\u05D2', 150, 680, true),
      item('\u05D3', 280, 660, true),
      item('\u05D4', 200, 660, true),
      item('\u05D5', 120, 660, true),
    ]);
    const labels = lines.flatMap((l) => l.segments?.map((s) => s.text) ?? []);
    const text = pdfV2Pages([page(1, lines)]).pages[0]?.text;
    expect(text).toBe(`[diagram labels: ${labels.join(', ')}]`);
    expect(labels.slice(1, 3)).toEqual(['\u05D1', '\u05D2']);
  });

  it('reads a multi-word Hebrew label in logical order inside the collapsed line', () => {
    const lines = linesOf([
      item('\u05D0', 200, 700, true),
      item('\u05E2\u05D5\u05DC\u05DD', 250, 680, true),
      item('\u05E9\u05DC\u05D5\u05DD', 275, 680, true),
      item('\u05D2', 150, 680, true),
      item('\u05D3', 280, 660, true),
      item('\u05D4', 120, 660, true),
    ]);
    const text = pdfV2Pages([page(1, lines)]).pages[0]?.text;
    expect(text).toContain('\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD');
  });

  it('keeps the lines around a run', () => {
    const lines = [
      line('The tree below is balanced.', 740),
      ...linesOf([item('8', 200, 700), item('3', 150, 680), item('10', 250, 680), item('1', 120, 660)]),
      line('Insertion keeps it so after rotations.', 600),
    ];
    expect(pdfV2Pages([page(1, lines)]).pages[0]?.text).toBe(
      'The tree below is balanced.\n[diagram labels: 8, 3, 10, 1]\nInsertion keeps it so after rotations.',
    );
  });
});

describe('pdfV2Pages: after-word footnote markers', () => {
  const small = (text: string, y = 80, fs = 8) => line(text, y, { fs });
  const textOf = (lines: PdfLine[]) => {
    // Body text of size 10 dominates, so the footnote line (8) is clearly smaller.
    const filler = Array.from({ length: 3 }, (_, i) =>
      line('A long filler line of ordinary body text.', 500 - i * 20),
    );
    return pdfV2Pages([page(1, [...filler, ...lines])]);
  };

  it('C1: links the marker and rewrites the bare footnote line', () => {
    const result = textOf([line('Break recursion^2 into parts.', 600), small('2 Proof in the appendix.')]);
    const out = result.pages[0]?.text.split('\n') ?? [];
    expect(out).toContain('Break recursion[2] into parts.');
    expect(out).toContain('[2] Proof in the appendix.');
    expect(result.stats.footnotes).toBe(1);
  });

  it('C2: a footnote line that already reads [2] is left alone and the ref is rewritten', () => {
    const out = textOf([line('Break recursion^2 into parts.', 600), small('[2] Proof in the appendix.')])
      .pages[0]?.text;
    expect(out).toContain('Break recursion[2] into parts.');
    expect(out).toContain('[2] Proof in the appendix.');
  });

  it('C3: a marker without a footnote line is unchanged', () => {
    expect(textOf([line('Break recursion^2 into parts.', 600)]).pages[0]?.text).toContain('recursion^2');
  });

  it('C4: a short base (n^2, T(n) = n^2) is never a footnote ref', () => {
    const out = textOf([line('T(n) = n^2 and O(n^2).', 600), small('2 Proof in the appendix.')]).pages[0]
      ?.text;
    expect(out).toContain('T(n) = n^2 and O(n^2).');
    expect(out).toContain('\n2 Proof in the appendix.');
  });

  it('C5: a footnote-like line at body size, or in the top zone, rewrites nothing', () => {
    const body10 = textOf([line('Break recursion^2 into parts.', 600), line('2 Proof in the appendix.', 80)]);
    expect(body10.pages[0]?.text).toContain('recursion^2');
    const top = textOf([line('Break recursion^2 into parts.', 400), small('2 Proof in the appendix.', 700)]);
    expect(top.pages[0]?.text).toContain('recursion^2');
  });

  it('C6: a two-digit marker in braces', () => {
    const out = textOf([line('The problem^{12} again.', 600), small('12 See chapter two.')]).pages[0]?.text;
    expect(out).toContain('The problem[12] again.');
    expect(out).toContain('[12] See chapter two.');
  });

  it('C7: an asterisk marker', () => {
    const out = textOf([line('A word^* here.', 600), small('* Note that this holds.')]).pages[0]?.text;
    expect(out).toContain('A word[*] here.');
    expect(out).toContain('[*] Note that this holds.');
  });

  it('leaves exponents of function names alone', () => {
    const out = textOf([
      line('sin^2 x + cos^2 x = 1', 600),
      line('Then log^2 n grows.', 580),
      small('2 Proof in the appendix.'),
    ]).pages[0]?.text;
    expect(out).toContain('sin^2 x + cos^2 x = 1');
    expect(out).toContain('Then log^2 n grows.');
  });

  it('leaves a unit exponent alone, and a marker followed by math', () => {
    const out = textOf([
      line('The room has 12 meters^2 of floor.', 600),
      line('Set value^2 + 1 here.', 580),
      small('2 Proof in the appendix.'),
    ]).pages[0]?.text;
    expect(out).toContain('12 meters^2 of floor.');
    expect(out).toContain('value^2 + 1');
  });

  it('leaves a bare unit word with an exponent alone even when its number has a footnote', () => {
    const out = textOf([
      line('The flux is measured per meters^2 of surface.', 600),
      line('Rates in seconds^2 are rare.', 580),
      small('2 Proof in the appendix.'),
    ]).pages[0]?.text;
    expect(out).toContain('per meters^2 of surface.');
    expect(out).toContain('seconds^2 are rare.');
  });

  it('does not link on a math-flagged page', () => {
    const filler = line('A long filler line of ordinary body text.', 500);
    const p = page(
      1,
      [filler, line('Break recursion^2 into parts.', 600), small('2 Proof in the appendix.')],
      {
        math: true,
      },
    );
    expect(pdfV2Pages([p]).pages[0]?.text).toContain('recursion^2');
  });

  it('only links a marker that has its own footnote', () => {
    const out = textOf([line('Alpha^3 and beta^2 end.', 600), small('2 Proof in the appendix.')]).pages[0]
      ?.text;
    expect(out).toContain('Alpha^3 and beta[2] end.');
  });
});
