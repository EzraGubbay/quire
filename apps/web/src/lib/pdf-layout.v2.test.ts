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
