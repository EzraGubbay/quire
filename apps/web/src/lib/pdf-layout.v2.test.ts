import { describe, expect, it } from 'vitest';
import {
  isMathExtensionFont,
  isMathItalicFont,
  isMathSymbolFont,
  isSymbolFont,
  layoutPage,
  type PdfTextItem,
  resolveLevels,
} from './pdf-layout';

// Hand-built pdf.js text items for the opt-in layout v2. Every glyph is half an em wide unless `width` is given.
type Spec = {
  size?: number;
  rtl?: boolean;
  font?: string;
  mono?: boolean;
  symbol?: boolean;
  mathItalic?: boolean;
  mathExtension?: boolean;
  mathSymbol?: boolean;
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
    ...(o.symbol ? { symbol: true } : {}),
    ...(o.mathItalic ? { mathItalic: true } : {}),
    ...(o.mathExtension ? { mathExtension: true } : {}),
    ...(o.mathSymbol ? { mathSymbol: true } : {}),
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

  it('reads a control glyph inside an item as a space when it recurs and the font writes no real spaces', () => {
    const page = v2([make('This\u0003is\u0003a\u0003test', 72, 700, { eol: true })]);
    expect(page).toMatchObject({ text: 'This is a test', unmapped: 0 });
  });

  it('keeps U+FFFD for an in-item control when the font also writes real spaces', () => {
    const str = 'de\u0001ne the pro\u0001le of the ref\u0001ne';
    expect(v2([make(str, 72, 700, { eol: true })])).toMatchObject({
      text: 'de\uFFFDne the pro\uFFFDle of the ref\uFFFDne',
      unmapped: 3,
    });
  });

  it('keeps U+FFFD for single-word ligature items of an italic font whose spaces are separate items', () => {
    const it = (str: string, x: number) => make(str, x, 700, { font: 'italic' });
    const items = [
      make('We', 72, 700),
      it(' ', 82),
      it('de\u0001ne', 87),
      it(' ', 112),
      it('speci\u0001c', 117),
      it(' ', 152),
      it('pro\u0001le', 157),
    ];
    items[items.length - 1] = { ...(items[items.length - 1] as PdfTextItem), eol: true };
    expect(v2(items)).toMatchObject({
      text: 'We de\uFFFDne speci\uFFFDc pro\uFFFDle',
      unmapped: 3,
    });
  });

  it('keeps U+FFFD when an in-item control recurs fewer than three times', () => {
    expect(v2([make('This\u0003is\u0003a test', 72, 700, { eol: true })])).toMatchObject({
      text: 'This\uFFFDis\uFFFDa test',
      unmapped: 2,
    });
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
      make('\uF8EB', 72, 710),
      make('\uF8EC', 72, 700),
      make('\uF8ED', 72, 690),
      make('x', 78, 700, { eol: true }),
    ];
    expect(v2(pieces).text).toBe('(x');
  });

  it('maps the Symbol trademark pieces to their signs', () => {
    expect(v2([make('a\uF8E8\uF8E9\uF8EA', 72, 700, { eol: true })]).text).toBe('a®©™');
  });
});

describe('layout v2: Word Symbol private-use characters', () => {
  it('maps the Symbol codes of a Symbol-font item', () => {
    const items = [make('\uF061 \uF0A3 \uF062', 72, 700, { symbol: true, eol: true })];
    expect(v2(items).text).toBe('\u03B1 \u2264 \u03B2');
  });

  it('leaves the same characters alone in any other font, and in v1', () => {
    const items = [make('\uF061 \uF0A3', 72, 700, { eol: true })];
    expect(v2(items).text).toBe('\uF061 \uF0A3');
    expect(v1([make('\uF061', 72, 700, { symbol: true, eol: true })]).text).toBe('\uF061');
  });

  it('keeps a Symbol private-use code that has no mapping', () => {
    expect(v2([make('\uF081', 72, 700, { symbol: true, eol: true })]).text).toBe('\uF081');
  });

  it('recognises Adobe Symbol by name, with or without a subset prefix', () => {
    for (const name of ['ABCDEF+Symbol', 'SymbolMT', 'Symbol', 'ABCDEF+Symbol,Bold', 'Symbol-Regular']) {
      expect(isSymbolFont(name), name).toBe(true);
    }
    for (const name of ['Wingdings', 'Symbola', 'MT-Extra', 'ABCDEF+Wingdings-Regular', '']) {
      expect(isSymbolFont(name), name).toBe(false);
    }
  });

  it('feeds the delimiter pieces of a Symbol item to the piece repair', () => {
    expect(v2([make('\uF0E8x', 72, 700, { symbol: true, eol: true })]).text).toBe('(x');
    expect(v2([make('\uF0D6x', 72, 700, { symbol: true, eol: true })]).text).toBe('\u221Ax');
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

describe('layout v2: scripts need a base', () => {
  it('turns a superscript at the start of a line into a footnote marker', () => {
    const items = [
      make('2', 72, 702, { size: 6 }),
      make('Break the problem into parts.', 76, 700, { size: 9, eol: true }),
    ];
    expect(v1(items).text).toBe('^2Break the problem into parts.');
    expect(v2(items).text).toBe('[2] Break the problem into parts.');
  });

  it('keeps a superscript that touches its base', () => {
    const items = [
      make('recursion', 72, 700),
      make('2', 117, 704, { size: 7 }),
      make('is used', 124, 700, { eol: true }),
    ];
    expect(v1(items).text).toBe('recursion^2 is used');
    expect(v2(items).text).toBe('recursion^2 is used');
  });

  it('reads a superscript that floats away from every base as plain text', () => {
    const items = [make('word', 72, 700), make('x', 102, 704, { size: 7, eol: true })];
    expect(v1(items).text).toBe('word^x');
    expect(v2(items).text).toBe('word x');
  });

  it('lets a superscript share the base of the subscript before it (x_i^2)', () => {
    const items = [
      make('value', 72, 700),
      make('i', 97, 698.5, { size: 7 }),
      make('2', 97, 704, { size: 7, eol: true }),
    ];
    expect(v2(items).text).toBe('value_i^2');
  });

  it('puts a footnote marker at the right edge of a right-to-left line', () => {
    const items = [make('שלב', 100, 700, { rtl: true }), make('3', 116, 704, { size: 6, eol: true })];
    expect(v2(items).text).toBe('[3] שלב');
  });

  describe('code lines', () => {
    const code = (advance: number, mono = true): PdfTextItem[] => {
      const w = (n: number, size = 10) => n * advance * size;
      return [
        make('Graph', 72, 700, { mono, width: w(5) }),
        make('*', 72 + w(5), 702, { mono, size: 7.5, width: w(1, 7.5) }),
        make(' g, int n, float', 72 + w(5) + w(1, 7.5), 700, { mono, width: w(16), eol: true }),
      ];
    };
    it('gives a monospace line no scripts', () => {
      expect(v1(code(0.6)).text).toBe('Graph^* g, int n, float');
      expect(v2(code(0.6)).text).toBe('Graph* g, int n, float');
    });
    it('still reads a pointer-sized script after a base in a line that is not code', () => {
      // 0.5 em runs are what any equal-width subset font gives: not a code font.
      expect(v2(code(0.5)).text).toBe('Graph^* g, int n, float');
      expect(v2(code(0.6, false)).text).toBe('Graph^* g, int n, float');
    });
  });
});

describe('layout v2: review fixes', () => {
  it('keeps a superscript set after an italic correction (V^2, Y^n)', () => {
    expect(v2([make('V', 72, 700), make('2', 79.5, 704, { size: 7, eol: true })]).text).toBe('V^2');
    expect(v2([make('Y', 72, 700), make('n', 79.5, 704, { size: 7, eol: true })]).text).toBe('Y^n');
  });

  it('keeps both limits of an integral painted superscript first', () => {
    const items = [
      make('∫', 72, 700, { width: 4.44 }),
      make('1', 78.7, 705, { size: 7 }),
      make('0', 76.4, 695, { size: 7 }),
      make('f(x) dx', 86, 700, { eol: true }),
    ];
    expect(v2(items).text).toBe('∫^1_0 f(x) dx');
  });

  it('collapses a bar built from four copies', () => {
    const copies = [700, 693.4, 686.8, 680.2].map((y) => make('∣', 82, y, { size: 10.9 }));
    const items = [make('a', 72, 700), ...copies, make('b', 90, 700, { eol: true })];
    expect(v2(items).text).toBe('a ∣ b');
    const parens = [700, 693.4, 686.8, 680.2].map((y) => make('(', 82, y));
    expect(v2([make('a', 72, 700), ...parens, make('b', 90, 700, { eol: true })]).text).toBe('a ( b');
  });

  it('does not merge the delimiters of two equations stacked at the same x', () => {
    const column = (top: number) => [
      make('\uF8EB', 72, top + 10),
      make('\uF8EC', 72, top),
      make('\uF8ED', 72, top - 10),
      make('x', 78, top, { eol: true }),
    ];
    expect(v2([...column(700), ...column(600)]).text).toBe('(x\n(x');
  });

  it('does not take a line of digits for code', () => {
    const items = [
      make('103 102 101', 72, 700, { mono: true, width: 66, eol: true }),
      make('5', 142, 704, { size: 7, mono: true }),
    ];
    expect(v2(items).text).toBe(v1(items).text);
  });
});

describe('layout v2: rejoining a split word', () => {
  it('puts the 0 of 10 back after the 1 although another line was painted in between', () => {
    const items = [
      make('Node 1', 72, 700, { eol: true }),
      make('other line', 72, 686, { eol: true }),
      make('0', 102, 700, { eol: true }),
    ];
    expect(v1(items).text).toBe('Node 1\nother line\n0');
    expect(v2(items).text).toBe('Node 10\nother line');
  });

  it('puts a label back together', () => {
    const items = [
      make('Lab', 72, 700, { eol: true }),
      make('next box', 72, 686, { eol: true }),
      make('el', 87, 700, { eol: true }),
    ];
    expect(v1(items).text).toBe('Lab\nnext box\nel');
    expect(v2(items).text).toBe('Label\nnext box');
  });

  it('does not join two columns on one baseline', () => {
    const items = [
      make('left column', 72, 700, { eol: true }),
      make('between', 72, 686, { eol: true }),
      make('right column', 237, 700, { eol: true }),
    ];
    expect(v2(items).text).toBe(v1(items).text);
  });

  it('does not join table cells with a gap of half an em', () => {
    const items = [
      make('12', 72, 700, { eol: true }),
      make('between', 72, 686, { eol: true }),
      make('34', 87, 700, { eol: true }),
    ];
    expect(v2(items).text).toBe(v1(items).text);
  });

  it('does not join a letter and a punctuation mark', () => {
    const items = [
      make('word', 72, 700, { eol: true }),
      make('between', 72, 686, { eol: true }),
      make(',', 92, 700, { eol: true }),
    ];
    expect(v2(items).text).toBe(v1(items).text);
  });

  it('puts a Hebrew word painted in two boxes back in reading order', () => {
    const items = [
      make('\u05DE\u05D9', 115, 700, { rtl: true, eol: true }),
      make('between', 72, 686, { eol: true }),
      make('\u05D5\u05DF', 105, 700, { rtl: true, eol: true }),
    ];
    expect(v2(items).text).toBe('\u05DE\u05D9\u05D5\u05DF\nbetween');
  });
});

describe('layout v2: boxes on one baseline of a right-to-left line', () => {
  const heb = (str: string, x: number, y = 700, extra: Spec = {}) => make(str, x, y, { rtl: true, ...extra });
  // A second Hebrew line makes the page right-to-left dominant.
  const paragraph = [heb('תרגיל מיון שלב', 400, 740, { eol: true })];

  it('keeps the three cells of a table row apart and in order (TeX, painted left to right)', () => {
    const row = [
      make('12.5', 72, 700),
      make('O(n log n)', 130, 700),
      heb('מיון מיזוג', 220, 700, { eol: true }),
    ];
    expect(v1([...paragraph, ...row]).text.split('\n')[1]).toBe('מיון מיזוג 12.5 O(n log n)');
    expect(v2([...paragraph, ...row]).text.split('\n')[1]).toBe('מיון מיזוג O(n log n) 12.5');
  });

  it('keeps the cells apart when the row was written in logical order (Word)', () => {
    const row = [heb('מיון מיזוג', 220), make('O(n log n)', 130, 700), make('12.5', 72, 700, { eol: true })];
    expect(v2([...paragraph, ...row]).text.split('\n')[1]).toBe('מיון מיזוג O(n log n) 12.5');
  });

  it('puts a Hebrew box after the English box painted before it on the same baseline', () => {
    const row = [make('Step 3: sort (n = 10)', 72, 700), heb('שלב 3: מיון', 230, 700, { eol: true })];
    expect(v2([...paragraph, ...row]).text.split('\n')[1]).toBe('שלב 3: מיון Step 3: sort (n = 10)');
  });

  it('never cuts a line without right-to-left text', () => {
    const items = [make('a = b', 72, 700), make('c = d', 172, 700, { eol: true })];
    expect(v2(items).text).toBe(v1(items).text);
  });
});

describe('layout v2: full-size stacked fractions', () => {
  const stack = (num: string, den: string, x: number): PdfTextItem[] => [
    make(num, x, 706),
    make(den, x, 694),
  ];
  it('reads n over 2, n over 4, n over 8 around plus signs as fractions', () => {
    const items = [
      ...stack('n', '2', 72),
      make('+', 82, 700),
      ...stack('n', '4', 92),
      make('+', 102, 700),
      ...stack('n', '8', 112),
    ].map((it, i, all) => ({
      ...it,
      eol: i === all.length - 1 || it.str === '2' || it.str === '4' || it.str === '+',
    }));
    expect(v2(items).text).toBe('n/2 + n/4 + n/8');
    expect(v2(items).mathScore).toBeGreaterThanOrEqual(9);
  });

  it('leaves two stacked table cells next to a centred word alone', () => {
    const items = [...stack('3', '4', 72), make('Total', 82, 700)].map((it) => ({ ...it, eol: true }));
    expect(v2(items).text).not.toContain('/');
  });

  it('does not stack a pair without an operator beside it', () => {
    expect(v2(stack('n', '2', 72).map((it) => ({ ...it, eol: true }))).text).toBe('n\n2');
  });

  it('keeps script-size pairs on the script path', () => {
    const items = [
      make('T', 72, 700),
      make('=', 80, 700),
      make('n', 90, 704, { size: 7 }),
      make('n', 90, 698, { size: 7, eol: true }),
    ];
    expect(v2(items).text).toBe('T = n/n');
  });
});

describe('layout v2: small review notes', () => {
  it('reads a narrow control glyph that recurs between words as a space glyph', () => {
    const gap = (x: number) => make('\u0001', x, 700, { width: 2 });
    const items = [
      make('ab', 72, 700),
      gap(82),
      make('cd', 84, 700),
      gap(94),
      make('ef', 96, 700),
      gap(106),
      make('gh', 108, 700, { eol: true }),
    ];
    expect(v2(items)).toMatchObject({ text: 'ab cd ef gh', unmapped: 0 });
  });

  it('keeps a lone narrow control glyph visible and counted', () => {
    const items = [
      make('ab', 72, 700),
      make('\u0001', 82, 700, { width: 2 }),
      make('cd', 84, 700, { eol: true }),
    ];
    expect(v2(items)).toMatchObject({ text: 'ab\uFFFDcd', unmapped: 1 });
  });

  it('drops text painted twice a hair apart (fake bold)', () => {
    const items = [make('Bold', 72, 700), make('Bold', 72.4, 700.3, { eol: true })];
    expect(v2(items).text).toBe('Bold');
  });
});

describe('layout v2: review round 1', () => {
  const stackAt = (num: string, den: string, x: number): PdfTextItem[] => [
    make(num, x, 706),
    make(den, x, 694),
  ];
  const noFraction = (items: PdfTextItem[]) => {
    expect(v2(items.map((it) => ({ ...it, eol: true }))).text).not.toContain('/');
  };

  it('does not read a column vector in parentheses as a fraction', () => {
    noFraction([
      make('v', 72, 700),
      make('=', 80, 700, { width: 5 }),
      make('(', 88, 695, { width: 4.6 }),
      ...stackAt('1', '2', 94),
      make(')', 100, 695, { width: 4.6 }),
    ]);
  });

  it('does not read matrix columns as fractions', () => {
    noFraction([
      make('A', 72, 700),
      make('=', 80, 700, { width: 5 }),
      make('[', 88, 695, { width: 3 }),
      ...stackAt('1', '3', 93),
      ...stackAt('2', '4', 103),
      make(']', 110, 695, { width: 3 }),
    ]);
    // Without bracket items the neighbouring column still says matrix.
    noFraction([
      make('A', 72, 700),
      make('=', 80, 700, { width: 5 }),
      ...stackAt('1', '3', 93),
      ...stackAt('2', '4', 103),
    ]);
  });

  it('does not read a cases bracket or a comma list as a fraction', () => {
    noFraction([
      make('f(x)', 72, 700, { width: 18 }),
      make('=', 92, 700, { width: 5 }),
      make('{', 99, 695, { width: 4 }),
      ...stackAt('1,', '0,', 105),
    ]);
    noFraction([make('x', 72, 700), make('=', 80, 700), ...stackAt('1,', '0,', 90)]);
  });

  it('does not read a label ending in an equals sign next to two cells as a fraction', () => {
    noFraction([make('Total =', 50, 700), ...stackAt('10', '20', 92)]);
  });

  it('does not take a hyphen at the end of a line for an operator', () => {
    noFraction([
      make('see the', 72, 712),
      make('-', 108, 706),
      make('rest', 118, 712),
      make('word', 118, 700),
    ]);
  });

  it('keeps the genuine fractions beside operators', () => {
    const items = [...stackAt('n', '2', 72), make('+', 82, 700), ...stackAt('n', '4', 92)].map(
      (it, i, all) => ({ ...it, eol: i === all.length - 1 }),
    );
    expect(v2(items).text).toBe('n/2 + n/4');
  });

  describe('Hebrew boxes on a left-to-right page', () => {
    const english = [
      make('This is a long English paragraph line with many words', 72, 760, { eol: true }),
      make('and another long English line to make it dominant', 72, 748, { eol: true }),
    ];
    const heb = (str: string, x: number, o: Spec = {}) => make(str, x, 740, { rtl: true, ...o });
    it('keeps Hebrew words with wide gaps in reading order', () => {
      const row = [heb('אחת', 400), heb('שתיים', 350), heb('שלוש', 300, { eol: true })];
      expect(v2([...english, ...row]).text.split('\n')[2]).toBe('אחת שתיים שלוש');
    });
    it('keeps the order v1 gives when an English word sits between the boxes', () => {
      const row = [heb('אחת', 400), make('PDF', 360, 740), heb('שלוש', 300, { eol: true })];
      expect(v2([...english, ...row]).text).toBe(v1([...english, ...row]).text);
    });
  });

  it('does not take overlapping letters of a word for fake bold', () => {
    const items = [
      make('wi', 72, 700),
      make('l', 82, 700, { width: 2.5 }),
      make('l', 84.5, 700, { width: 2.5 }),
      make('s', 87, 700, { eol: true }),
    ];
    expect(v2(items).text).toBe('wills');
    const two = [make('i', 72, 700, { width: 2.5 }), make('i', 74.5, 700, { width: 2.5, eol: true })];
    expect(v2(two).text).toBe('ii');
  });

  it('rejoins a label whose pieces have slightly different sizes', () => {
    const items = [
      make('Lab', 72, 700, { eol: true }),
      make('next box', 72, 686, { eol: true }),
      make('el', 87, 700, { size: 10.9, eol: true }),
    ];
    expect(v2(items).text).toBe('Label\nnext box');
  });
});

describe('layout v2: lines with geometry (opt-in)', () => {
  const withLines = (items: PdfTextItem[]) => layoutPage(items, { version: 2, lines: true });

  it('returns no lines key unless asked, for v1 and v2', () => {
    const items = [make('hello world', 72, 700, { eol: true })];
    expect('lines' in layoutPage(items)).toBe(false);
    expect('lines' in layoutPage(items, { version: 2 })).toBe(false);
    expect('lines' in layoutPage(items, { version: 1, lines: true })).toBe(false);
  });

  it('gives each output line its baseline, extent and size, and joins back to the text', () => {
    const items = [
      make('First line', 72, 700, { eol: true }),
      make('Second', 90, 680, { size: 12, eol: true }),
    ];
    const page = withLines(items);
    expect(page.lines?.map((l) => l.text).join('\n')).toBe(page.text);
    expect(page.lines).toHaveLength(2);
    expect(page.lines?.[0]).toMatchObject({ text: 'First line', y: 700, x0: 72, fs: 10 });
    expect(page.lines?.[1]).toMatchObject({ text: 'Second', y: 680, x0: 90, fs: 12 });
    expect(page.lines?.[0]?.x1).toBeCloseTo(72 + 10 * 5, 5);
  });

  it('splits a row of tree nodes into its boxes', () => {
    const page = withLines([make('3', 100, 700), make('10', 160, 700, { eol: true })]);
    expect(page.lines?.[0]?.segments?.map((s) => s.text)).toEqual(['3', '10']);
    expect(page.lines?.[0]?.segments?.[1]?.x0).toBe(160);
  });

  it('gives a one-box line a single segment', () => {
    const page = withLines([make('word', 72, 700, { eol: true })]);
    expect(page.lines?.[0]?.segments).toEqual([{ text: 'word', x0: 72, x1: 92 }]);
  });

  it('computes no segments for a long sentence line', () => {
    const sentence = 'A long sentence that is certainly more than forty-eight characters wide.';
    const page = withLines([make(sentence, 72, 700, { eol: true })]);
    expect(page.lines?.[0]?.text).toBe(sentence);
    expect(page.lines?.[0]?.segments).toBeUndefined();
  });

  it('orders segments right to left on a right-to-left page', () => {
    const page = withLines([
      make('אב', 200, 700, { rtl: true }),
      make('גד', 100, 700, { rtl: true, eol: true }),
    ]);
    const segs = page.lines?.[0]?.segments ?? [];
    expect(segs).toHaveLength(2);
    expect(segs[0]?.x0).toBeGreaterThan(segs[1]?.x0 ?? 0);
  });

  it('reads the words of a multi-word right-to-left segment in logical order', () => {
    const page = withLines([
      make('\u05E2\u05D5\u05DC\u05DD', 200, 700, { rtl: true }),
      make('\u05E9\u05DC\u05D5\u05DD', 225, 700, { rtl: true }),
      make('\u05D2', 100, 700, { rtl: true, eol: true }),
    ]);
    expect(page.lines?.[0]?.segments?.map((s) => s.text)).toEqual([
      '\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD',
      '\u05D2',
    ]);
  });

  it('reads a Latin multi-word box on a Hebrew page left to right', () => {
    const page = withLines([
      make('\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD \u05D1\u05D3\u05D9\u05E7\u05D4', 72, 720, {
        rtl: true,
        eol: true,
      }),
      make('Big', 100, 700),
      make('O', 119, 700),
      make('\u05D2', 300, 700, { rtl: true, eol: true }),
    ]);
    const segs = page.lines?.[1]?.segments?.map((sg) => sg.text) ?? [];
    expect(segs).toContain('Big O');
    expect(segs).not.toContain('O Big');
  });

  it('reads a Hebrew multi-word box on a Latin page right to left', () => {
    const page = withLines([
      make('A whole line of plain Latin text on this page', 72, 720, { eol: true }),
      make('\u05E2\u05D5\u05DC\u05DD', 200, 700, { rtl: true }),
      make('\u05E9\u05DC\u05D5\u05DD', 225, 700, { rtl: true }),
      make('X', 72, 700, { eol: true }),
    ]);
    const segs = page.lines?.[1]?.segments?.map((sg) => sg.text) ?? [];
    expect(segs).toContain('\u05E9\u05DC\u05D5\u05DD \u05E2\u05D5\u05DC\u05DD');
  });

  it('keeps the join invariant on a mix of hand-built pages', () => {
    const pages = [
      [make('a', 72, 700), make('b', 150, 700), make('c', 72, 680, { eol: true })],
      [make('x', 72, 700), make('2', 78, 704, { size: 7, eol: true })],
      [make('Title', 72, 750, { size: 18, eol: true }), make('body text here', 72, 700, { eol: true })],
    ];
    for (const items of pages) {
      const page = withLines(items);
      expect(page.lines?.map((l) => l.text).join('\n')).toBe(page.text);
    }
  });
});

describe('layout v2: TeX math italic runs', () => {
  const text = (str: string, mathItalic = true) => [make(str, 72, 700, { mathItalic, eol: true })];

  it('recognises math-italic BaseFont names', () => {
    for (const n of [
      'ABCDEF+CMMI10',
      'CMMIB10',
      'ABCDEF+LMMathItalic10-Regular',
      'EURM10',
      'txmiaX',
      'pxmiaX',
    ])
      expect(isMathItalicFont(n)).toBe(true);
    for (const n of ['CMR10', 'ABCDEF+Symbol', 'Times-Roman', '']) expect(isMathItalicFont(n)).toBe(false);
  });

  it('removes the fake spaces pdf.js puts inside a math-italic item', () => {
    expect(v2(text('DSP ACE')).text).toBe('DSPACE');
    expect(v2(text('DT IM E')).text).toBe('DTIME');
    expect(v2(text('P oly')).text).toBe('Poly');
    expect(v2(text('N P')).text).toBe('NP');
  });

  it('keeps the space after a punctuation mark', () => {
    expect(v2(text('x, y')).text).toBe('x, y');
  });

  it('changes nothing when the flag is off, and v1 ignores it', () => {
    expect(v2(text('DSP ACE', false)).text).toBe('DSP ACE');
    expect(v1(text('DSP ACE')).text).toBe('DSP ACE');
  });
});

describe('layout v2: TeX calligraphic runs', () => {
  const text = (str: string, mathSymbol = true) => [make(str, 72, 700, { mathSymbol, eol: true })];

  it('recognises math-symbol BaseFont names', () => {
    for (const n of ['ABCDEF+CMSY10', 'CMBSY10', 'LMMathSymbols10-Regular', 'LMMathSymbols7-Bold'])
      expect(isMathSymbolFont(n)).toBe(true);
    for (const n of ['CMR10', 'CMMI10', 'CMEX10', 'Symbol', '']) expect(isMathSymbolFont(n)).toBe(false);
  });

  it('removes the fake space between two calligraphic capitals', () => {
    expect(v2(text('N P')).text).toBe('NP');
    expect(v2(text('P S P')).text).toBe('PSP');
  });

  it('keeps the gaps between symbols, and changes nothing without the flag or in v1', () => {
    expect(v2(text('\u222A \u2265 \u2208')).text).toBe('\u222A \u2265 \u2208');
    expect(v2(text('N P', false)).text).toBe('N P');
    expect(v1(text('N P')).text).toBe('N P');
  });
});

describe('layout v2: TeX math-extension glyphs', () => {
  const ext = (str: string, x = 72, font = 'cmex') =>
    make(str, x, 700, { font, mathExtension: true, width: 5, eol: true });
  const read = (str: string) => v2([ext(str)]).text;

  it('recognises math-extension BaseFont names', () => {
    for (const n of ['ABCDEF+CMEX10', 'CMEX7', 'LMMathExtension10-Regular'])
      expect(isMathExtensionFont(n)).toBe(true);
    for (const n of ['CMR10', 'CMSY10', 'txex', 'Symbol', '']) expect(isMathExtensionFont(n)).toBe(false);
  });

  it('reads each glyph by its code', () => {
    expect(read('P')).toBe('\u2211');
    expect(read('X')).toBe('\u2211');
    expect(read('Q')).toBe('\u220F');
    expect(read('\u0010')).toBe('(');
    expect(read('p')).toBe('\u221A');
    expect(read('g')).toBe('\u02DC');
  });

  it('keeps pdf.js spaces and drops the pieces of a taller glyph', () => {
    expect(read('P P')).toBe('\u2211 \u2211');
    // 0x30 is the top piece of a parenthesis, 0x7A a brace tip.
    expect(read('P0z')).toBe('\u2211');
  });

  it('reads the high codes the Type1 font repeats the low ones at', () => {
    expect(read('\u00A1\u00A2')).toBe('()');
    expect(read('\u0001\u0080')).toBe(')(');
    expect(read('P\u00AD')).toBe('\u2211\u27E8');
  });

  it('leaves a font with a Unicode map alone', () => {
    // XeTeX and Latin Modern read `(` as U+0028, which is the code of a big brace.
    expect(v2([ext('(', 72), ext('\u2211', 90), ext(')', 108)]).text).toBe('( \u2211 )');
    expect(read('()')).toBe('()');
    expect(read('[]{}/|')).toBe('[]{}/|');
    // A mapped font reads `\Big\backslash` as U+005C, which is the code of a big union.
    expect(read('(\\)')).toBe('(\\)');
    expect(read('[\\]')).toBe('[\\]');
  });

  it('decides each font on the page by itself', () => {
    const items = [ext('P', 72, 'raw'), ext('(', 90, 'mapped'), ext('\u220F', 108, 'mapped')];
    expect(v2(items).text).toBe('\u2211 ( \u220F');
  });

  it('reads a stacked pair a little way inside a big parenthesis as a fraction', () => {
    // A gap of 0.18 em, no word space after a typed `(`, whose pair would hang on it as scripts.
    const inside = (first: PdfTextItem) =>
      v2([
        first,
        make('z', 78.8, 704, { size: 7 }),
        make('w', 78.8, 696, { size: 7 }),
        make('.', 90, 700, { eol: true }),
      ]).text;
    expect(inside(make('(', 72, 700, { width: 5 }))).toContain('^z_w');
    expect(inside(ext('\u0000'))).toContain('z/w');
  });

  it('changes nothing in another font, and v1 ignores the flag', () => {
    expect(v2([make('P', 72, 700, { eol: true })]).text).toBe('P');
    expect(v1([ext('P')]).text).toBe('P');
  });
});

describe('layout v2: 8-bit Hebrew fonts read as Latin-1', () => {
  const label = (str: string, font = 'h8') => make(str, 200, 700, { font, eol: true });

  it('maps and reverses a label whose font holds only 0xE0-0xFA letters', () => {
    const body = make('\u05D0\u05D1\u05D2', 300, 700, { rtl: true, font: 'hebrew' });
    const page = v2([body, label('\u00E4\u00EC\u00E0\u00F9')]);
    expect(page.text).toContain('\u05E9\u05D0\u05DC\u05D4');
    expect(page.text).toContain('\u05D0\u05D1\u05D2');
  });

  it('mirrors the brackets of a visual-order run, so a parenthesised word keeps its brackets', () => {
    const page = v2([label('(\u00E4\u00EC\u00E0\u00F9)')]);
    expect(page.text).toContain('(\u05E9\u05D0\u05DC\u05D4)');
    expect(page.text).not.toContain(')\u05E9\u05D0\u05DC\u05D4(');
  });

  it('reads the brackets of an NHE8 run, whose codes are logical, by reversing alone', () => {
    // NHE8 fonts swap the bracket glyphs, so pdf.js reads `)…(` for a painted `(…)`.
    expect(v2([label(')\u00E4\u00EC\u00E0\u00F9(')]).text).toBe('(\u05E9\u05D0\u05DC\u05D4)');
  });

  it('reads a lone bracket by the convention the font shows elsewhere on the page', () => {
    const lone = (evidence: string, str: string) =>
      v2([make(evidence, 200, 720, { font: 'h8', eol: true }), label(str)]).text.split('\n')[1];
    // Classic HE8 (shapes): a "(" glyph left of a right-to-left word is that word's closing bracket.
    expect(lone('(\u00E4\u00EC\u00E0\u00F9)', '(\u00E4\u00EC\u00E0\u00F9')).toBe('\u05E9\u05D0\u05DC\u05D4)');
    expect(lone('(\u00E4\u00EC\u00E0\u00F9)', '1) \u00E4\u00EC\u00E0\u00F9')).toBe(
      '\u05E9\u05D0\u05DC\u05D4 (1',
    );
    // NHE8 (codes): the same glyph is read as `)`, already the logical character.
    expect(lone(')\u00E4\u00EC\u00E0\u00F9(', ')\u00E4\u00EC\u00E0\u00F9')).toBe('\u05E9\u05D0\u05DC\u05D4)');
    expect(lone(')\u00E4\u00EC\u00E0\u00F9(', '1( \u00E4\u00EC\u00E0\u00F9')).toBe(
      '\u05E9\u05D0\u05DC\u05D4 (1',
    );
  });

  it('reads a lone bracket as main does when the page shows no convention', () => {
    // No pair to go by: the run is only reversed and the page's mirror vote (here: none) decides.
    expect(v2([label('(\u00E4\u00EC\u00E0\u00F9')]).text).toBe('\u05E9\u05D0\u05DC\u05D4(');
    expect(v2([label('1) \u00E4\u00EC\u00E0\u00F9')]).text).toBe('\u05E9\u05D0\u05DC\u05D4 )1');
  });

  it('decides the convention per font, and a tie is no evidence', () => {
    const he8 = make('(\u00E4\u00EC\u00E0\u00F9)', 200, 720, { font: 'he8', eol: true });
    const nhe8 = make(')\u00E4\u00EC\u00E0\u00F9(', 200, 700, { font: 'nhe8', eol: true });
    expect(v2([he8, nhe8]).text).toBe('(\u05E9\u05D0\u05DC\u05D4)\n(\u05E9\u05D0\u05DC\u05D4)');
    // One line each way in the same font: as main, the runs are only reversed and the page vote decides.
    const tie = [
      make('(\u00E4\u00EC\u00E0\u00F9)', 200, 740, { font: 'h8', eol: true }),
      make(')\u00E4\u00EC\u00E0\u00F9(', 200, 720, { font: 'h8', eol: true }),
    ];
    expect(v2(tie).text).toBe(')\u05E9\u05D0\u05DC\u05D4(\n(\u05E9\u05D0\u05DC\u05D4)');
  });

  it('weighs each kind of bracket on its own, so a misread `]` spoils only the square ones', () => {
    // dvips bitmap fonts come back from pdf.js with `]` as U+2104; the parentheses still show the convention.
    const shapes = v2([label('[\u00E4\u00EC\u00E0\u00F9\u2104 (\u00E4\u00EC\u00E0\u00F9)')]).text;
    expect(shapes).toBe('(\u05E9\u05D0\u05DC\u05D4) \u2104\u05E9\u05D0\u05DC\u05D4]');
    const codes = v2([label('\u2104\u00E4\u00EC\u00E0\u00F9[ )\u00E4\u00EC\u00E0\u00F9(')]).text;
    expect(codes).toBe('(\u05E9\u05D0\u05DC\u05D4) [\u05E9\u05D0\u05DC\u05D4\u2104');
  });

  it('keeps a digit group inside brackets in order while mirroring the brackets', () => {
    const page = v2([label('(\u00E4\u00EC\u00E0\u00F9 12)')]);
    expect(page.text).toContain('12');
    expect(page.text).not.toContain('21');
    expect(page.text).toContain('(12 \u05E9\u05D0\u05DC\u05D4)');
  });

  // Split-bracket lines: TeX paints a line left to right, so the brackets of `(x)` arrive in items of their own or
  // at the edge of a word's item. Once the font's convention is known, its bracket items convert with its letters.
  const h8 = (str: string, x: number, y = 700, eol = false) => make(str, x, y, { font: 'h8', eol });
  const latin = (str: string, x: number, y = 700) => make(str, x, y, { font: 'latin' });
  // Painted (visual, left to right) Latin-1 forms of הפונקציה, רציפה and שאלה.
  const FUNCTION_VIS = '\u00E4\u00E9\u00F6\u00F7\u00F0\u00E5\u00F4\u00E4';
  const CONTINUOUS_VIS = '\u00E4\u00F4\u00E9\u00F6\u00F8';
  const QUESTION_VIS = '\u00E4\u00EC\u00E0\u00F9';
  const FUNCTION = '\u05D4\u05E4\u05D5\u05E0\u05E7\u05E6\u05D9\u05D4';
  const CONTINUOUS = '\u05E8\u05E6\u05D9\u05E4\u05D4';
  const QUESTION = '\u05E9\u05D0\u05DC\u05D4';

  it('reads a bracket-only item of a Hebrew font in a split-bracket line', () => {
    // `הפונקציה (x).` painted as `.(` / `x` / `) <word>`.
    const items = [h8('.(', 200), latin('x', 210), h8(`) ${FUNCTION_VIS}`, 215, 700, true)];
    expect(v2(items).text).toBe(`${FUNCTION} (x).`);
  });

  it('reads (x) at the start of a right-to-left line', () => {
    // `(x) רציפה` painted as `<word> (` / `x` / `)`.
    const items = [h8(`${CONTINUOUS_VIS} (`, 200), latin('x', 235), h8(')', 240, 700, true)];
    expect(v2(items).text).toBe(`(x) ${CONTINUOUS}`);
  });

  it('reads a page with a bracket-only line and an in-item bracket line without reversing x', () => {
    const items = [
      h8('(', 200, 720),
      latin('x', 205, 720),
      h8(')', 210, 720),
      h8(` ${FUNCTION_VIS}`, 215, 720, true),
      h8(`(${QUESTION_VIS})`, 200, 700, true),
    ];
    const text = v2(items).text;
    expect(text).not.toContain(')x(');
    expect(text).toContain('(x)');
    expect(text).toContain(`(${QUESTION})`);
  });

  it('reads `), (` painted between two math items in a right-to-left line', () => {
    // `הפונקציה (x), (y)` painted as `(` / `y` / `) ,(` / `x` / `) <word>`.
    const items = [
      h8('(', 200),
      latin('y', 205),
      h8(') ,(', 210),
      latin('x', 230),
      h8(`) ${FUNCTION_VIS}`, 235, 700, true),
    ];
    expect(v2(items).text).toBe(`${FUNCTION} (x), (y)`);
  });

  it('does not mirror twice when a bracketed word is split over two items', () => {
    for (const split of [
      [h8(`(${QUESTION_VIS}`, 200), h8(')', 225, 700, true)],
      [h8('(', 200), h8(`${QUESTION_VIS})`, 205, 700, true)],
    ]) {
      const text = v2(split).text;
      expect(text).toBe(`(${QUESTION})`);
      expect(text).not.toContain(`)${QUESTION}(`);
    }
  });

  // A Unicode TeX body paints `(` word `)` left to right (bracket shapes); an 8-bit label is converted to logical
  // order by readLatin1Hebrew, brackets included (mirrored for shapes, as read for NHE8 codes).
  const body = (y: number) => [
    make('(', 100, y, { rtl: true }),
    make('אבג', 105, y, { rtl: true }),
    make(')', 120, y, { rtl: true, eol: true }),
  ];
  const BODY = '(אבג)';
  const boxLabel = (y: number) => make(`(${QUESTION_VIS})`, 200, y, { font: 'h8', eol: true });

  it('does not mirror a converted 8-bit label again on a page with a Unicode body', () => {
    const text = v2([...body(720), ...body(740), boxLabel(700)]).text;
    expect(text).toBe(`${BODY}\n${BODY}\n(${QUESTION})`);
  });

  it('does not mirror a converted NHE8 label on a page whose Unicode body votes to mirror', () => {
    const codesLabel = make(`)${QUESTION_VIS}(`, 200, 700, { font: 'h8', eol: true });
    expect(v2([...body(720), ...body(740), codesLabel]).text).toBe(`${BODY}\n${BODY}\n(${QUESTION})`);
  });

  it('keeps a token only partly converted in the page mirror vote, as main does', () => {
    // A superscript run of a converted 8-bit item and a Latin `(1)` is one token: it is not final (`logical` needs
    // every item converted), so the body's mirror vote flips its brackets as it did on main.
    const base = [latin('a', 60), latin('=', 68), latin('b', 76), latin('+', 84), latin('c', 92)];
    const script = [
      make(QUESTION_VIS, 97, 704, { font: 'h8', size: 6 }),
      make('(1)', 109, 704, { size: 6, eol: true }),
    ];
    const text = v2([...body(760), ...body(740), boxLabel(720), ...base, ...script]).text;
    expect(text.split('\n')[3]).toBe(`^}${QUESTION})1({a = b + c`);
  });

  it('lets a converted label cast the page mirror vote it cast before conversion', () => {
    expect(v2(body(720)).text).toBe(BODY);
    expect(v2([...body(720), boxLabel(700)]).text).toBe(`${BODY}\n(${QUESTION})`);
    // A Unicode lone bracket has no vote of its own: a classic HE8 pair votes to mirror it, as on main; an NHE8
    // pair votes as read (nothing mirrored), as on main too.
    const lone = [make('(', 100, 720, { rtl: true }), make('אבג', 105, 720, { rtl: true, eol: true })];
    expect(v2([...lone, boxLabel(700)]).text).toBe(`אבג)\n(${QUESTION})`);
    const codesLabel = make(`)${QUESTION_VIS}(`, 200, 700, { font: 'h8', eol: true });
    expect(v2([...lone, codesLabel]).text).toBe(`אבג(\n(${QUESTION})`);
  });

  it('leaves Latin fonts with accents, and a font with too few such letters, alone', () => {
    expect(v2([label('caf\u00E9 \u00E9t\u00E9')]).text).toBe('caf\u00E9 \u00E9t\u00E9');
    expect(v2([label('\u00E0 \u00E0')]).text).toBe('\u00E0 \u00E0');
  });

  it('keeps a Latin font with 4+ accented letters of 3+ kinds Latin, because it has other letters too', () => {
    // è é é à: four letters in 0xE0-0xFA, three kinds, so only the other letters tell it is French.
    const text = 'cr\u00E8me br\u00FBl\u00E9e \u00E9t\u00E9 \u00E0 la mode';
    expect(v2([label(text)]).text).toBe(text);
  });

  it('needs 4 such letters and 3 kinds of them', () => {
    // Three letters of three kinds, and four letters of two kinds, stay as they are.
    expect(v2([label('\u00E4\u00EC\u00E0')]).text).toBe('\u00E4\u00EC\u00E0');
    expect(v2([label('\u00E4\u00EC\u00E4\u00EC')]).text).toBe('\u00E4\u00EC\u00E4\u00EC');
    // Four letters of three kinds convert.
    expect(v2([label('\u00E4\u00EC\u00E0\u00E4')]).text).toBe('\u05D4\u05D0\u05DC\u05D4');
  });

  describe('numbers in an 8-bit Hebrew font keep their order (#282)', () => {
    // A first line makes h8 an 8-bit Hebrew font; the second line is a word and a number item painted right of it.
    const first = h8(`${QUESTION_VIS} ${FUNCTION_VIS}`, 200, 720, true);
    const second = (num: string) =>
      v2([first, h8(QUESTION_VIS, 200), h8(num, 225, 700, true)]).text.split('\n')[1];

    it('leaves a bracketed number item with no Hebrew letter as it is', () => {
      expect(second('(1,2)')).toBe(`(1,2) ${QUESTION}`);
      expect(second('(1998-2001)')).toBe(`(1998-2001) ${QUESTION}`);
      expect(second('[3, 5]')).toBe(`[3, 5] ${QUESTION}`);
    });

    it('converts a bracket-only item when the font shows its convention, and leaves it as main does otherwise', () => {
      const shapes = h8(`(${QUESTION_VIS})`, 200, 740, true);
      const withShapes = v2([shapes, first, h8(QUESTION_VIS, 200), h8('(', 225, 700, true)]).text;
      expect(withShapes.split('\n')[2]).toBe(`) ${QUESTION}`);
      expect(second('(')).toBe(`( ${QUESTION}`);
    });

    it('leaves a punctuation-only item of a Hebrew font as it is (no bracket in it)', () => {
      const shapes = h8(`(${QUESTION_VIS})`, 200, 720, true);
      const items = [shapes, latin('ab', 150), h8('.:', 160), make('cd', 170, 700, { eol: true })];
      expect(v2(items).text.split('\n')[1]).toBe('ab.:cd');
    });

    it('converts nothing in a font that also has Latin letters, brackets or not', () => {
      const items = [h8(`(${QUESTION_VIS})`, 200, 720, true), h8('(ab)', 200, 700, true)];
      expect(v2(items).text).toBe(`(${QUESTION_VIS})\n(ab)`);
    });

    it('keeps `1,2` and `1998-2001` whole when reversing an item with Hebrew letters', () => {
      const line = (str: string) => v2([first, h8(str, 200, 700, true)]).text.split('\n')[1];
      expect(line(`(1,2) ${QUESTION_VIS}`)).toBe(`${QUESTION} (1,2)`);
      expect(line(`1998-2001 ${QUESTION_VIS}`)).toBe(`${QUESTION} 1998-2001`);
      expect(line(`12:30 ${QUESTION_VIS}`)).toBe(`${QUESTION} 12:30`);
    });
  });

  it('leaves v1 alone', () => {
    expect(v1([label('\u00E4\u00EC\u00E0\u00F9')]).text).toBe('\u00E4\u00EC\u00E0\u00F9');
  });
});

describe('layout v2: paired brackets in logical right-to-left lines (N0)', () => {
  const heb = (str: string, x: number, y = 700, extra: Spec = {}) => make(str, x, y, { rtl: true, ...extra });
  const paragraph = [heb('תרגיל מיון שלב', 400, 740, { eol: true })];

  it('keeps f(x) intact in a Word line', () => {
    // Logical order: Hebrew word, then f ( x ) as separate items, then another Hebrew word to the left.
    const line = [
      heb('הפונקציה', 330),
      make('f', 300, 700),
      make('(', 305, 700),
      make('x', 310, 700),
      make(')', 315, 700),
      heb('גדלה', 250, 700, { eol: true }),
    ];
    expect(v2([...paragraph, ...line]).text.split('\n')[1]).toContain('f(x)');
  });

  it('keeps f(x) intact in a right-to-left Word line, where `)` sits between Latin and Hebrew (N0 wiring)', () => {
    // Hebrew words as items of their own make the line's base right to left. Without N0 the `)` between x and
    // the next Hebrew word takes the base direction and the gap on its far side: `f(x )`.
    const line = [
      heb('הפונקציה', 336),
      heb('אם', 323),
      make('f', 300, 700),
      make('(', 305, 700),
      make('x', 310, 700),
      make(')', 315, 700),
      heb('גדלה', 277),
      heb('תמיד', 254, 700, { eol: true }),
    ];
    expect(v2([...paragraph, ...line]).text.split('\n')[1]).toBe('הפונקציה אם f(x) גדלה תמיד');
  });

  it('gives a pair holding a base-direction token the base direction, whatever precedes it (N0)', () => {
    const seq = [
      { text: 'f', cls: 'L' },
      { text: '(', cls: 'N' },
      { text: '\u05D0', cls: 'R' },
      { text: 'x', cls: 'L' },
      { text: ')', cls: 'N' },
      { text: '\u05D1', cls: 'R' },
    ] as const;
    // Hebrew inside the pair matches the base, so the pair is R even though Latin precedes it.
    expect(
      resolveLevels(
        seq.map((t) => ({ ...t })),
        'R',
        { n0: true },
      ),
    ).toEqual([2, 1, 1, 2, 1, 1]);
  });

  it('gives the closing bracket of a Latin call the direction of its contents (N0)', () => {
    const seq = () =>
      [
        { text: 'f', cls: 'L' },
        { text: '(', cls: 'N' },
        { text: 'x', cls: 'L' },
        { text: ')', cls: 'N' },
        { text: '\u05D0', cls: 'R' },
      ] as const;
    // Without N0 the `)` is between L and R, so it takes the base direction (level 1); with it, it joins f(x).
    expect(
      resolveLevels(
        seq().map((t) => ({ ...t })),
        'R',
      )[3],
    ).toBe(1);
    expect(
      resolveLevels(
        seq().map((t) => ({ ...t })),
        'R',
        { n0: true },
      ),
    ).toEqual([2, 2, 2, 2, 1]);
  });

  it('keeps brackets around Hebrew in the embedding direction', () => {
    const seq = [
      { text: '\u05D0', cls: 'R' },
      { text: '(', cls: 'N' },
      { text: 'x', cls: 'L' },
      { text: ')', cls: 'N' },
      { text: '\u05D1', cls: 'R' },
    ] as const;
    expect(
      resolveLevels(
        seq.map((t) => ({ ...t })),
        'R',
        { n0: true },
      ),
    ).toEqual([1, 1, 2, 1, 1]);
  });
});
