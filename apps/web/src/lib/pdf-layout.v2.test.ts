import { describe, expect, it } from 'vitest';
import { layoutPage, type PdfTextItem } from './pdf-layout';

// Hand-built pdf.js text items for the opt-in layout v2. Every glyph is half an em wide unless `width` is given.
type Spec = {
  size?: number;
  rtl?: boolean;
  font?: string;
  mono?: boolean;
  width?: number;
  eol?: boolean;
};
const make = (str: string, x: number, y: number, o: Spec = {}): PdfTextItem => {
  const size = o.size ?? 10;
  return {
    str,
    rtl: o.rtl ?? false,
    x,
    y,
    width: o.width ?? Array.from(str).length * 0.5 * size,
    fontSize: size,
    fontName: o.font ?? (o.rtl ? 'hebrew' : 'latin'),
    eol: o.eol ?? false,
    ...(o.mono ? { mono: true } : {}),
  };
};
const v1 = (items: PdfTextItem[]) => layoutPage(items);
const v2 = (items: PdfTextItem[]) => layoutPage(items, { version: 2 });

describe('layout v2: glyph repair', () => {
  it('counts unmapped glyphs and leaves v1 alone', () => {
    const items = [make('a\u0001b', 72, 700, { eol: true })];
    expect(v1(items)).toEqual({ text: 'a\u0001b', mathScore: 0 });
    expect(v2(items)).toEqual({ text: 'a\uFFFDb', mathScore: 0, unmapped: 1 });
  });

  it('blanks a zero-width control glyph (a space stand-in) without counting it', () => {
    const items = [
      make('ab', 72, 700),
      make('\u0000', 82, 700, { width: 0 }),
      make('cd', 82, 700, { eol: true }),
    ];
    expect(v2(items)).toMatchObject({ text: 'abcd', unmapped: 0 });
  });

  it('keeps only the delimiter piece of a Symbol big delimiter', () => {
    const pieces = [
      make('', 72, 710),
      make('', 72, 700),
      make('', 72, 690),
      make('x', 78, 700, { eol: true }),
    ];
    expect(v2(pieces).text).toBe('(x');
  });

  it('maps the Symbol trademark pieces to their signs', () => {
    expect(v2([make('a', 72, 700, { eol: true })]).text).toBe('a®©™');
  });
});

describe('layout v2: stacked delimiter dedupe', () => {
  it('keeps the two n of an inline fraction', () => {
    const items = [
      make('T', 72, 700),
      make('=', 80, 700),
      make('n', 90, 704, { size: 7 }),
      make('n', 90, 698, { size: 7 }),
      make('+', 97, 700),
      make('x', 105, 700, { eol: true }),
    ];
    expect(v1(items).text).toBe('T =^n + x');
    expect(v2(items).text).toBe('T = n/n + x');
  });

  it('keeps the two 1 of x_1^1', () => {
    const items = [
      make('x', 72, 700),
      make('1', 77, 698.5, { size: 7 }),
      make('1', 77, 704, { size: 7 }),
      make('+', 85, 700, { eol: true }),
    ];
    expect(v1(items).text).toBe('x_1 +');
    expect(v2(items).text).toBe('x_1^1 +');
  });

  it('still drops the second piece of a stacked bar', () => {
    const items = [
      make('a', 72, 700),
      make('\u2223', 82, 700, { size: 10.9 }),
      make('\u2223', 82, 693.4, { size: 10.9 }),
      make('b', 90, 700, { eol: true }),
    ];
    expect(v1(items).text).toBe(v2(items).text);
    expect(v2(items).text).toBe('a \u2223 b');
  });

  it('does not drop a repeated delimiter that is far away vertically', () => {
    const items = [make('(', 72, 700), make('(', 72, 660), make('a', 80, 700, { eol: true })];
    expect(v2(items).text).not.toBe(v1(items).text);
  });
});
