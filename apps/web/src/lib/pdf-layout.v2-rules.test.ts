import { describe, expect, it } from 'vitest';
import type { PdfRule } from '@/core/extraction/pdf-rules';
import { layoutPage, type PdfTextItem } from './pdf-layout';

// Hand-built pdf.js text items plus the thin rules of the page. Every glyph is half an em wide.
const make = (str: string, x: number, y: number, o: { size?: number; eol?: boolean } = {}): PdfTextItem => {
  const size = o.size ?? 10;
  return {
    str,
    rtl: false,
    x,
    y,
    width: Array.from(str).length * 0.5 * size,
    fontSize: size,
    fontName: 'latin',
    eol: o.eol ?? false,
  };
};
const rule = (x0: number, x1: number, y: number): PdfRule => ({ x0, x1, y0: y, y1: y + 0.5 });
const v2 = (items: PdfTextItem[], rules: PdfRule[] = []) => layoutPage(items, { version: 2, rules });

describe('layout v2: overlines from rules', () => {
  // `S ≤ S̄` on a baseline at 700: S at 72 (5 wide), ≤ at 80, S at 90; the bar sits 8 pt above the baseline.
  const tex = [make('S', 72, 700), make('\u2264', 80, 700), make('S', 90, 700, { eol: true })];

  it('marks a bar over the last of three TeX items', () => {
    expect(v2(tex, [rule(90, 95, 708)]).text).toBe('S \u2264 \\overline{S}');
    expect(v2(tex).text).toBe('S \u2264 S');
  });

  it('splits one Word item at the covered character', () => {
    const word = [make('S\u2264S', 72, 700, { eol: true })];
    expect(v2(word, [rule(82, 87, 708)]).text).toBe('S\u2264\\overline{S}');
  });

  it('keeps the split pieces in place on a page with lines before and after', () => {
    const items = [
      make('the line before', 72, 720, { eol: true }),
      make('ABC', 72, 700, { eol: true }),
      make('the line after', 72, 680, { eol: true }),
    ];
    expect(v2(items, [rule(77, 82, 708)]).text).toBe('the line before\nA\\overline{B}C\nthe line after');
  });

  it('wraps a bar across items into one overline', () => {
    const items = [make('x', 72, 700), make('\u2227', 77, 700), make('y', 82, 700, { eol: true })];
    expect(v2(items, [rule(72, 87, 708)]).text).toBe('\\overline{x\u2227y}');
  });

  it('ignores a table rule, an underline and a rule far wider than its text', () => {
    expect(v2(tex, [rule(40, 500, 708)]).text).toBe('S \u2264 S');
    expect(v2(tex, [rule(90, 95, 699)]).text).toBe('S \u2264 S');
    expect(v2(tex, [rule(60, 150, 708)]).text).toBe('S \u2264 S');
  });

  it('still gives an overline when the previous line crosses the rule ends', () => {
    const above = make('a long line of text above it', 60, 720, { eol: true });
    const items = [above, make('S', 90, 700, { eol: true })];
    expect(v2(items, [rule(90, 95, 708)]).text).toBe('a long line of text above it\n\\overline{S}');
  });
});

describe('layout v2: fraction bars from rules', () => {
  it('reads a multi-item numerator over a denominator beside an operator', () => {
    const items = [
      make('T', 72, 700),
      make('=', 82, 700),
      make('n', 95, 706),
      make('+1', 100, 706),
      make('2', 100, 694, { eol: true }),
    ];
    expect(v2(items, [rule(94, 110, 703)]).text).toBe('T = (n+1)/2');
  });

  it('reads a fraction with no operator beside it', () => {
    const items = [make('a', 72, 706, { eol: true }), make('b', 72, 694, { eol: true })];
    expect(v2(items, [rule(70, 80, 703)]).text).toBe('a/b');
    expect(v2(items).text).toBe('a\nb');
  });

  it('does not wrap the denominator of a stacked fraction in an overline', () => {
    // a/b is stacked first (the narrowest rule); the wider bar under it has no free numerator left, and the
    // text under it spans the bar the way an overlined run would.
    const items = [
      make('a', 76, 722, { eol: true }),
      make('b', 76, 710, { eol: true }),
      make('cdef', 70, 697, { eol: true }),
    ];
    const text = v2(items, [rule(74, 82, 717), rule(70, 90, 705)]).text;
    expect(text).toContain('a/b');
    expect(text).toContain('cdef');
    expect(text).not.toContain('\\overline');
  });

  it('leaves two cells split by a wide row rule alone', () => {
    const items = [make('cell one', 72, 706, { eol: true }), make('cell two', 72, 694, { eol: true })];
    expect(v2(items, [rule(60, 540, 703)]).text).toBe('cell one\ncell two');
  });

  it('gives v1 the same output with and without rules', () => {
    const items = [make('a', 72, 706, { eol: true }), make('b', 72, 694, { eol: true })];
    expect(layoutPage(items, { rules: [rule(70, 80, 703)] })).toEqual(layoutPage(items));
  });
});

describe('layout v2: an upper limit painted before its big operator', () => {
  it('attaches n over ∑ with i=1 under it, and not as a fraction', () => {
    const items = [
      make('n', 74, 716, { size: 7, eol: true }),
      { ...make('\u2211', 72, 700, { size: 12, eol: true }), width: 14 },
      make('i=1', 72, 692, { size: 7, eol: true }),
      make('x', 90, 700, { eol: true }),
    ];
    const text = v2(items).text;
    expect(text).toContain('\u2211');
    expect(text).not.toContain('/');
    expect(text.replace(/\s/g, '')).toMatch(/^\u2211(\^n_\{i=1\}|_\{i=1\}\^n)x$/);
  });

  it('leaves a small line over something that is not a big operator alone', () => {
    const items = [make('n', 74, 716, { size: 7, eol: true }), make('x', 72, 700, { eol: true })];
    expect(v2(items).text).toBe('n\nx');
  });
});
