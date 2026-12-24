import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/documents', () => ({ getDocument: vi.fn(), getDocumentPages: vi.fn() }));
vi.mock('@/lib/files', () => ({ readStoredFile: vi.fn(), filePath: vi.fn() }));
vi.mock('@/lib/pdf', () => ({ openPdfAnalyzer: vi.fn() }));
vi.mock('@/lib/slides', () => ({ renderPages: vi.fn() }));
vi.mock('./courses', () => ({ resolveCourse: vi.fn() }));

const { buildTextResult, formatRanges, pageHeader, parsePageSpec, pastEnd, SPARSE_CHARS } = await import(
  './content'
);

describe('parsePageSpec', () => {
  it('defaults to every page', () => {
    expect(parsePageSpec(undefined, 4)).toEqual([1, 2, 3, 4]);
    expect(parsePageSpec('  ', 2)).toEqual([1, 2]);
  });
  it('parses singles, ranges, lists and open ends, sorted and de-duplicated', () => {
    expect(parsePageSpec('3', 9)).toEqual([3]);
    expect(parsePageSpec('2-4', 9)).toEqual([2, 3, 4]);
    expect(parsePageSpec('7, 1-2 ,2', 9)).toEqual([1, 2, 7]);
    expect(parsePageSpec('8-', 9)).toEqual([8, 9]);
  });
  it('clamps to the document and rejects nonsense', () => {
    expect(parsePageSpec('4-99', 5)).toEqual([4, 5]);
    expect(() => parsePageSpec('9', 5)).toThrow(/5 page/);
    expect(() => parsePageSpec('0', 5)).toThrow(/Bad page range/);
    expect(() => parsePageSpec('5-2', 5)).toThrow(/Bad page range/);
    expect(() => parsePageSpec('one', 5)).toThrow(/Bad page range/);
  });
  it('returns nothing for an empty document', () => {
    expect(parsePageSpec(undefined, 0)).toEqual([]);
  });
});

describe('pastEnd', () => {
  it('is true only when the selection names a page after the last one', () => {
    expect(pastEnd('1-6', 5)).toBe(true);
    expect(pastEnd('6,1', 5)).toBe(true);
    expect(pastEnd('1-5', 5)).toBe(false);
    expect(pastEnd('3-', 5)).toBe(false);
    expect(pastEnd(undefined, 5)).toBe(false);
  });
});

describe('formatRanges', () => {
  it('compresses runs and round-trips through parsePageSpec', () => {
    const pages = [1, 2, 3, 7, 9, 10];
    expect(formatRanges(pages)).toBe('1-3,7,9-10');
    expect(parsePageSpec(formatRanges(pages), 10)).toEqual(pages);
    expect(formatRanges([])).toBe('');
  });
});

describe('buildTextResult', () => {
  const words = (n: number) => `${'lorem ipsum '.repeat(n)}`.trim();
  const base = { title: 'Project: Waze', courseName: 'Parallel Systems', pageCount: 5 };

  it('lays out every page with markers when it fits', () => {
    const r = buildTextResult({
      ...base,
      pageTexts: (n) => `text of page ${n} ${words(5)}`,
      wanted: [1, 2, 3, 4, 5],
    });
    expect(r.shown).toEqual([1, 2, 3, 4, 5]);
    expect(r.remaining).toEqual([]);
    expect(r.text).toContain('# Project: Waze');
    expect(r.text).toContain('5 pages · showing pages 1-5');
    for (const n of [1, 2, 3, 4, 5]) expect(r.text).toContain(`--- Page ${n} ---\ntext of page ${n}`);
    expect(r.text).not.toContain('More pages');
  });

  it('stops at the budget and says how to continue', () => {
    const r = buildTextResult({
      ...base,
      pageTexts: () => 'x'.repeat(400),
      wanted: [1, 2, 3, 4, 5],
      budget: 1000,
    });
    expect(r.shown).toEqual([1, 2]);
    expect(r.remaining).toEqual([3, 4, 5]);
    expect(r.text).toContain('pages="3-5"');
    expect(r.text.length).toBeLessThan(1300);
  });

  it('names the left-out pages in the header, near the top', () => {
    const r = buildTextResult({
      ...base,
      pageCount: 6,
      pageTexts: () => 'z'.repeat(5000),
      wanted: [1, 2, 3, 4, 5, 6],
      budget: 12_000,
    });
    expect(r.remaining).toEqual([3, 4, 5, 6]);
    const line2 = r.text.split('\n')[1] as string;
    expect(line2).toContain('NOT shown (text budget): pages 3-6; call get_file again with pages="3-6"');
    expect(r.text.indexOf('NOT shown')).toBeLessThan(400);
    expect(r.text).toContain('[More pages: pages 3-6 left out for the text budget.');
  });

  it('adds no left-out note when everything fits', () => {
    const r = buildTextResult({ ...base, pageTexts: () => 'short', wanted: [1, 2, 3, 4, 5] });
    expect(r.text).not.toContain('NOT shown');
  });

  it('says in the header that the file ends before the requested range does', () => {
    const input = { ...base, pageTexts: () => 'short', wanted: [1, 2, 3, 4, 5] };
    const plain = buildTextResult(input).text.split('\n')[1];
    expect(plain).toBe('Course: Parallel Systems · 5 pages · showing pages 1-5');
    expect(buildTextResult({ ...input, pastEnd: true }).text.split('\n')[1]).toBe(
      `${plain} · the file ends at page 5`,
    );
  });

  it('names a cut page in the header', () => {
    const r = buildTextResult({ ...base, pageTexts: () => 'y'.repeat(5000), wanted: [2, 3], budget: 1000 });
    expect(r.text.split('\n')[1]).toContain('page 2 cut at 1000 characters');
  });

  it('cuts a single page larger than the budget instead of returning nothing', () => {
    const r = buildTextResult({ ...base, pageTexts: () => 'y'.repeat(5000), wanted: [2, 3], budget: 1000 });
    expect(r.shown).toEqual([2]);
    expect(r.remaining).toEqual([3]);
    expect(r.text).toContain('page 2 cut at 1000 characters');
  });

  it('flags figure-only pages and points at get_page_images', () => {
    const texts: Record<number, string> = { 1: words(20), 2: '', 3: 'Fig. 1', 4: words(20) };
    const r = buildTextResult({
      ...base,
      pageCount: 4,
      pageTexts: (n) => texts[n] ?? '',
      wanted: [1, 2, 3, 4],
    });
    expect(r.sparse).toEqual([2, 3]);
    expect('Fig. 1'.length).toBeLessThan(SPARSE_CHARS);
    expect(r.text).toContain('--- Page 2 ---\n[no extractable text on this page]');
    expect(r.text).toContain('get_page_images with pages="2-3"');
  });

  it('flags pages with embedded images even when they have text, next to the sparse-page hint', () => {
    const texts: Record<number, string> = {
      1: words(20),
      2: words(20),
      3: 'Fig. 1',
      4: words(20),
      5: words(20),
    };
    const r = buildTextResult({
      ...base,
      pageTexts: (n) => texts[n] ?? '',
      wanted: [1, 2, 3, 4, 5],
      // Page 3 has an image too, but it is already listed as a page with (almost) no text.
      figurePages: (n) => [1, 2, 3, 5].includes(n),
    });
    expect(r.sparse).toEqual([3]);
    expect(r.figures).toEqual([1, 2, 5]);
    expect(r.math).toEqual([]);
    expect(r.text).toContain(
      '[Pages 3 have little or no text (figures, diagrams or scans). Call get_page_images with pages="3" to see them.]',
    );
    expect(r.text).toContain(
      '[Pages 1-2,5 contain images or figures that this text does not include. ' +
        'Call get_page_images with pages="1-2,5" to see them.]',
    );
    expect(r.text).not.toContain('formulas');
  });

  it('flags math-heavy pages', () => {
    const r = buildTextResult({
      ...base,
      pageTexts: () => words(20),
      wanted: [1, 2, 3],
      mathPages: (n) => n === 2,
    });
    expect(r.math).toEqual([2]);
    expect(r.figures).toEqual([]);
    expect(r.text).toContain(
      '[Pages 2 contain formulas whose layout (fractions, sums, limits) is flattened in this text. ' +
        'Call get_page_images with pages="2" to read them exactly.]',
    );
  });

  it('only flags pages it shows', () => {
    const r = buildTextResult({
      ...base,
      pageTexts: () => 'x'.repeat(400),
      wanted: [1, 2, 3, 4, 5],
      budget: 1000,
      figurePages: () => true,
      mathPages: () => true,
    });
    expect(r.shown).toEqual([1, 2]);
    expect(r.figures).toEqual([1, 2]);
    expect(r.math).toEqual([1, 2]);
  });

  it('adds no flag footers without flags', () => {
    const r = buildTextResult({ ...base, pageTexts: () => words(20), wanted: [1, 2] });
    expect(r.figures).toEqual([]);
    expect(r.math).toEqual([]);
    expect(r.text).not.toContain('get_page_images');
  });

  it('never splits a surrogate pair when cutting a page', () => {
    const r = buildTextResult({ ...base, pageTexts: () => '𝑥'.repeat(3000), wanted: [1], budget: 1001 });
    expect(r.text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('keeps Hebrew text intact', () => {
    const r = buildTextResult({
      ...base,
      pageCount: 1,
      pageTexts: () => 'תרגיל 1: מערכות מקביליות — הגשה עד יום ראשון',
      wanted: [1],
    });
    expect(r.text).toContain('תרגיל 1: מערכות מקביליות');
  });
});

describe('pageHeader', () => {
  it('is the legacy header without a heading, or with nothing to add', () => {
    expect(pageHeader(3)).toBe('--- Page 3 ---');
    expect(pageHeader(3, undefined)).toBe('--- Page 3 ---');
    expect(pageHeader(3, { figure: false })).toBe('--- Page 3 ---');
    expect(pageHeader(3, { title: '', figure: false })).toBe('--- Page 3 ---');
    expect(pageHeader(3, { title: ' \n\t ', figure: false })).toBe('--- Page 3 ---');
  });

  it('adds the title, the figure pointer, or both', () => {
    expect(pageHeader(3, { title: 'Merge sort', figure: true })).toBe(
      '--- Page 3 \u00b7 Merge sort [figure: get_page_images pages=3] ---',
    );
    expect(pageHeader(3, { title: 'Merge sort', figure: false })).toBe('--- Page 3 \u00b7 Merge sort ---');
    expect(pageHeader(3, { figure: true })).toBe('--- Page 3 [figure: get_page_images pages=3] ---');
  });

  it('keeps a title on one line and stops it faking a page break', () => {
    expect(pageHeader(1, { title: 'a\nb\t c', figure: false })).toBe('--- Page 1 \u00b7 a b c ---');
    expect(pageHeader(1, { title: 'x ---- y', figure: false })).toBe('--- Page 1 \u00b7 x - y ---');
  });

  it('caps a long title at 120 characters with an ellipsis', () => {
    const h = pageHeader(1, { title: 'a'.repeat(200), figure: false });
    expect(h).toBe(`--- Page 1 \u00b7 ${'a'.repeat(119)}\u2026 ---`);
  });

  it('never splits a surrogate pair at the cap', () => {
    const h = pageHeader(1, { title: `${'a'.repeat(118)}\uD835\uDC65${'b'.repeat(10)}`, figure: false });
    expect(h).toBe(`--- Page 1 \u00b7 ${'a'.repeat(118)}\u2026 ---`);
    expect(h).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('turns C0 and C1 controls, NEL included, into spaces', () => {
    expect(pageHeader(1, { title: 'A\u0085B', figure: false })).toBe('--- Page 1 \u00b7 A B ---');
    expect(pageHeader(1, { title: 'A\u0000\u0007\u001bB\u007f\u0080\u009fC', figure: false })).toBe(
      '--- Page 1 \u00b7 A B C ---',
    );
    expect(pageHeader(1, { title: '\u0001\u0085\u009f', figure: false })).toBe('--- Page 1 ---');
  });

  it('leaves a Hebrew title in logical order', () => {
    expect(
      pageHeader(2, {
        title: '\u05de\u05d9\u05d5\u05df \u05de\u05d4\u05d9\u05e8 \u2013 Quicksort',
        figure: false,
      }),
    ).toBe('--- Page 2 \u00b7 \u05de\u05d9\u05d5\u05df \u05de\u05d4\u05d9\u05e8 \u2013 Quicksort ---');
  });
});

describe('buildTextResult with headings', () => {
  const base = { title: 'T', courseName: 'C', pageCount: 3 };

  it('is identical to today without pageHeading, or when it returns nothing', () => {
    const args = { ...base, pageTexts: (n: number) => `text ${n}`, wanted: [1, 2, 3] };
    const plain = buildTextResult(args).text;
    expect(buildTextResult({ ...args, pageHeading: () => undefined }).text).toBe(plain);
    expect(buildTextResult({ ...args, pageHeading: () => ({ figure: false }) }).text).toBe(plain);
  });

  it('writes the heading into the page header', () => {
    const r = buildTextResult({
      ...base,
      pageTexts: (n) => `text ${n}`,
      wanted: [1, 2],
      pageHeading: (n) => (n === 2 ? { title: 'Two', figure: true } : undefined),
    });
    expect(r.text).toContain('--- Page 1 ---\ntext 1');
    expect(r.text).toContain('--- Page 2 \u00b7 Two [figure: get_page_images pages=2] ---\ntext 2');
  });

  it('counts the longer header against the budget', () => {
    const args = { ...base, pageTexts: () => 'x'.repeat(40), wanted: [1, 2], budget: 130 };
    expect(buildTextResult(args).shown).toEqual([1, 2]);
    const r = buildTextResult({ ...args, pageHeading: () => ({ title: 'T'.repeat(30), figure: true }) });
    expect(r.shown).toEqual([1]);
    expect(r.remaining).toEqual([2]);
  });
});
