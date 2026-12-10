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

  // One case per guard: each variant of the ∑ shape above fails that guard alone, so n stays a line of its own.
  const limitShape = (n: PdfTextItem) => [
    n,
    { ...make('\u2211', 72, 700, { size: 12, eol: true }), width: 14 },
    make('i=1', 72, 692, { size: 7, eol: true }),
    make('x', 90, 700, { eol: true }),
  ];
  const attached = (n: PdfTextItem) => !v2(limitShape(n)).text.includes('\n');

  it('attaches the base shape (control for the guard cases)', () => {
    expect(attached(make('n', 74, 716, { size: 7, eol: true }))).toBe(true);
  });

  it('LIMIT_SIZE: a line nearly as big as the operator line is not a limit', () => {
    expect(attached(make('n', 74, 716, { size: 11, eol: true }))).toBe(false);
  });

  it('LIMIT_MAX_CHARS: more than 4 characters is not a limit', () => {
    expect(attached(make('n+1+2', 72, 716, { size: 7, eol: true }))).toBe(false);
  });

  it('LIMIT_ABOVE_MAX: a small line more than 2 em above the operator is not its limit', () => {
    expect(attached(make('n', 74, 726, { size: 7, eol: true }))).toBe(false);
  });

  it('LIMIT_CENTRE: a small line off to the side of the operator is not its limit', () => {
    expect(attached(make('n', 100, 716, { size: 7, eol: true }))).toBe(false);
  });

  it('leaves a small line over something that is not a big operator alone', () => {
    const items = [make('n', 74, 716, { size: 7, eol: true }), make('x', 72, 700, { eol: true })];
    expect(v2(items).text).toBe('n\nx');
  });
});

describe('layout v2: rules that are not fractions or overlines (#282)', () => {
  it('does not read a table header over its first row as a fraction', () => {
    // Header cells, a rule spanning them and the column padding (0.4 em each side), then the first data row.
    const items = [
      make('Method', 72, 706),
      make('Acc', 115, 706),
      make('F1', 140, 706, { eol: true }),
      make('Ours', 72, 694),
      make('91', 117, 694),
      make('88', 140, 694, { eol: true }),
    ];
    const text = v2(items, [rule(68, 154, 703)]).text;
    expect(text).not.toContain('/');
    expect(text).toContain('Method');
    expect(text).toContain('Ours');
  });

  it('does not read a one-column table as a fraction when another row follows at the same leading', () => {
    const items = [
      make('Name', 72, 706, { eol: true }),
      make('alpha', 72, 694, { eol: true }),
      make('beta', 72, 682, { eol: true }),
    ];
    expect(v2(items, [rule(72, 97, 703)]).text).toBe('Name\nalpha\nbeta');
  });

  it('does not overline a short cell under the header rule of a one-column table', () => {
    // `beta` is short enough to pass the underline-descender guard: only the table test keeps it plain.
    const items = [
      make('Name', 72, 706, { eol: true }),
      make('beta', 72, 694, { eol: true }),
      make('alfa', 72, 682, { eol: true }),
    ];
    expect(v2(items, [rule(72, 92, 703)]).text).toBe('Name\nbeta\nalfa');
  });

  describe('a paragraph line one step under a display fraction is not a table row', () => {
    // `a/2` on a display line (no operator beside it, so only the rule can make it a fraction), then the next
    // line at the numerator-to-denominator step under `2` (TeX's short skips).
    const display = [make('a', 95, 706, { eol: true }), make('2', 95, 694, { eol: true })];
    const read = (next: PdfTextItem) => v2([...display, next], [rule(94, 101, 703)]).text.split('\n')[0];

    it('reads the fraction when the next line runs past both ends of the bar', () => {
      expect(read(make('and the next line runs on', 40, 682, { eol: true }))).toBe('a/2');
    });

    it('reads the fraction when the next line starts inside the bar and runs past it', () => {
      expect(read(make('and so on', 95, 682, { eol: true }))).toBe('a/2');
    });

    it('reads the fraction when the next line starts before the bar and ends inside it', () => {
      expect(read(make('and so on', 52, 682, { eol: true }))).toBe('a/2');
    });

    it('still calls a cell inside the bar a row (control)', () => {
      expect(read(make('b', 95, 682, { eol: true }))).toBe('a');
    });
  });

  it('still reads two aligned fractions, one under the other', () => {
    const items = [
      make('a', 72, 706, { eol: true }),
      make('b', 72, 694, { eol: true }),
      make('c', 72, 682, { eol: true }),
      make('d', 72, 670, { eol: true }),
    ];
    expect(v2(items, [rule(70, 80, 703), rule(70, 80, 679)]).text).toBe('a/b\nc/d');
  });

  it('reads a rule just under a line (an underline with a descender) as an underline', () => {
    // `\underline{gypsum}`: the rule is 3.3 pt under the baseline; the next line is 12 pt lower.
    const items = [make('gypsum', 72, 712, { eol: true }), make('abcdefgh', 72, 700, { eol: true })];
    expect(v2(items, [{ x0: 72, x1: 102, y0: 708.45, y1: 708.95 }]).text).toBe('gypsum\nabcdefgh');
  });

  it('keeps an overline over a math-font run under a line set close above', () => {
    const above = make('gypsum', 72, 712, { eol: true });
    const below = { ...make('abcdefgh', 72, 700, { eol: true }), mathItalic: true };
    expect(v2([above, below], [{ x0: 72, x1: 102, y0: 708.45, y1: 708.95 }]).text).toContain(
      '\\overline{abcdef}',
    );
  });

  describe('overlines over a math run with operators, digits and parentheses', () => {
    // Each glyph is its own item (5 pt wide): letters in a math-italic face, the rest in a plain one.
    const run = (glyphs: string) =>
      Array.from(glyphs).map((c, i) => {
        const it = make(c, 72 + i * 5, 700, { eol: i === glyphs.length - 1 });
        return /\p{L}/u.test(c) ? { ...it, mathItalic: true } : it;
      });
    const above = make('gypsum', 72, 712, { eol: true });
    const bar = (n: number) => [{ x0: 72, x1: 72 + n * 5, y0: 708.45, y1: 708.95 }];
    for (const glyphs of ['A+B+C', 'f(x)+g(x)', 'X1+X2']) {
      it(`keeps the bar over ${glyphs} under a line set close above`, () => {
        const text = v2([above, ...run(glyphs)], bar(glyphs.length)).text;
        expect(text).toContain('\\overline{');
      });
    }

    it('still drops a bar that is an underline of plain text', () => {
      const plain = Array.from('abcdefgh').map((c, i) => make(c, 72 + i * 5, 700, { eol: i === 7 }));
      expect(v2([above, ...plain], bar(8)).text).not.toContain('\\overline');
    });

    // Glyph by glyph in a plain face, except the glyphs listed in `faces`.
    const plainRun = (glyphs: string, faces: Record<string, Partial<PdfTextItem>> = {}) =>
      Array.from(glyphs).map((c, i) => ({
        ...make(c, 72 + i * 5, 700, { eol: i === Array.from(glyphs).length - 1 }),
        ...(faces[c] ?? {}),
      }));
    // A full line above, as in a paragraph (a word as narrow as the run would make the bar a fraction bar).
    const line = make('a full line of text set above it', 40, 712, { eol: true });
    const barred = (run: PdfTextItem[]) => v2([line, ...run], bar(run.length)).text;

    it('keeps the bar over a text-face name with one math-italic letter (`\\mathrm{span}(v)`)', () => {
      expect(barred(plainRun('span(v)', { v: { mathItalic: true } }))).toContain('\\overline{span(v)}');
    });

    it('keeps the bar over a run with a math symbol, every glyph in a text face (`ℚ∩[0,1]`)', () => {
      expect(barred(plainRun('Q\u2229[0,1]'))).toContain('\\overline{Q\u2229[0,1]}');
    });

    it('keeps the bar over one Word item in a text face (`A∪B∪C`)', () => {
      const word = [make('A\u222AB\u222AC', 72, 700, { eol: true })];
      expect(v2([line, ...word], bar(5)).text).toContain('\\overline{A\u222AB\u222AC}');
    });

    it('keeps the bar over a letter in a Symbol face (`f(α)`, Word)', () => {
      expect(barred(plainRun('ef(\u03B1)', { '\u03B1': { symbol: true } }))).toContain('\\overline{');
    });

    it('keeps the bar over digits only (`\\overline{142857}`): no word to underline', () => {
      expect(barred(plainRun('142857'))).toContain('\\overline{142857}');
    });

    it('drops the bar over plain text with a hyphen (not a math symbol)', () => {
      expect(barred(plainRun('ab-cdef'))).not.toContain('\\overline');
    });
  });

  it('reads a rule just under a code run as its underline, not an overline of the line below', () => {
    const code = { ...make('make deploy', 72, 712, { eol: true }), width: 66, mono: true };
    const below = make('abcdefghijklmnopqrstu', 72, 700, { eol: true });
    expect(v2([code, below], [{ x0: 72, x1: 138, y0: 710.6, y1: 711 }]).text).toBe(
      'make deploy\nabcdefghijklmnopqrstu',
    );
  });

  it('does not draw one overline over characters on two baselines', () => {
    const items = [make('ab', 72, 702.5), make('cd', 82, 696.5, { eol: true })];
    expect(v2(items, [rule(72, 92, 708)]).text).not.toContain('\\overline');
  });

  it('keeps a fraction whose numerator has its own overline', () => {
    const items = [
      make('T', 72, 700),
      make('=', 82, 700),
      make('x', 95, 706),
      make('y', 95, 694, { eol: true }),
    ];
    expect(v2(items, [rule(95, 100, 714), rule(94, 101, 703)]).text).toBe('T = (\\overline{x})/y');
  });
});

// One case per guard: each shape is rejected by that guard alone (the others would accept it).
describe('layout v2: each rule guard on its own', () => {
  it('underline: text right on the rule makes it an underline, not an overline over the line below', () => {
    const items = [make('S', 90, 700, { eol: true }), make('T', 90, 690, { eol: true })];
    expect(v2(items, [rule(90, 95, 699)]).text).toBe('S\nT');
  });

  it('OVERLINE_MAX_EM: a rule over more than 15 em of text is not an overline', () => {
    const items = [make('x'.repeat(32), 72, 700, { eol: true })];
    expect(v2(items, [rule(72, 232, 708)]).text).toBe('x'.repeat(32));
  });

  it('OVERLINE_COVER: text covering under 80% of the rule is not overlined', () => {
    const items = [make('ab', 72, 700), make('cd', 92, 700, { eol: true })];
    expect(v2(items, [rule(72, 102, 708)]).text).not.toContain('\\overline');
  });

  it('OVERLINE_OVERHANG: a rule overhanging its text by more than 0.3 em is not an overline', () => {
    const items = [make('abcdefghij', 76, 700, { eol: true })];
    expect(v2(items, [rule(72, 126, 708)]).text).toBe('abcdefghij');
  });

  it('OVERLINE_BELOW_MAX: text more than 1.2 em under the rule is not overlined', () => {
    const items = [make('S', 90, 700, { eol: true })];
    expect(v2(items, [rule(90, 95, 713)]).text).toBe('S');
  });

  it('RULE_SLACK: a bar far wider than both sides is not a fraction bar', () => {
    const items = [make('a', 77, 706, { eol: true }), make('b', 77, 694, { eol: true })];
    expect(v2(items, [rule(60, 100, 703)]).text).toBe('a\nb');
  });

  it('RULE_CENTRE: a numerator off the bar centre is not a fraction', () => {
    const items = [make('abc', 70, 706, { eol: true }), make('wxyzuv', 70, 694, { eol: true })];
    expect(v2(items, [rule(70, 100, 703)]).text).toBe('abc\nwxyzuv');
  });

  it('rtl: right-to-left items are never overlined', () => {
    const items = [{ ...make('אב', 72, 700, { eol: true }), rtl: true, fontName: 'hebrew' }];
    expect(v2(items, [rule(72, 82, 708)]).text).toBe('אב');
  });
});

// More one-guard cases (#282 review): each shape sits on one side of one threshold.
describe('layout v2: rule thresholds, one case each side', () => {
  // A full paragraph line 0.33 em over a bar at 708.7 (where `\underline` sits under descenders), the run under it.
  const bar = (n: number, y0 = 708.45) => [{ x0: 72, x1: 72 + n * 5, y0, y1: y0 + 0.5 }];
  const line = (y = 712) => make('a full line of text set above it', 40, y, { eol: true });
  const plain = (str: string) => make(str, 72, 700, { eol: true });

  it('OVERLINE_SHORT_RUN: 4 plain glyphs under a line set close above keep their bar', () => {
    expect(v2([line(), plain('abcd')], bar(4)).text).toContain('\\overline{abcd}');
  });

  it('OVERLINE_SHORT_RUN: 5 plain glyphs under a line set close above are underlined text', () => {
    expect(v2([line(), plain('abcde')], bar(5)).text).not.toContain('\\overline');
  });

  it('UNDERLINE_DESCENDER_REACH: a line 0.6 em above the bar leaves a plain run overlined', () => {
    expect(v2([line(714.7), plain('abcdefgh')], bar(8)).text).toContain('\\overline{abcdefgh}');
  });

  it('OVERLINE_BASELINE: a subscript 0.3 em under its base stays under the same overline', () => {
    const items = [make('x', 72, 700), make('2', 77, 697, { size: 7, eol: true })];
    expect(v2(items, [{ x0: 72, x1: 80.5, y0: 708, y1: 708.5 }]).text).toContain('\\overline{x');
  });

  it('keeps the first of two bars over one item (the second cannot rewrite it again)', () => {
    const items = [make('A+B', 72, 700, { eol: true })];
    const text = v2(items, [rule(72, 77, 708), rule(72, 87, 710)]).text;
    expect(text).toBe('\\overline{A}+B');
  });

  describe('RULE_CELL_GAP', () => {
    // Two cells a row, 1.5 em apart, over and under a rule spanning them and 0.4 em of column padding: table cells.
    it('a 1.5 em gap on both sides is a table', () => {
      const items = [
        make('ab', 72, 706),
        make('cd', 97, 706, { eol: true }),
        make('ef', 72, 694),
        make('gh', 97, 694, { eol: true }),
      ];
      expect(v2(items, [rule(68, 111, 703)]).text).toBe('ab cd\nef gh');
    });

    it('a cell gap over the rule alone is a table', () => {
      const items = [
        make('ab', 72, 706),
        make('cd', 97, 706, { eol: true }),
        make('efghijk', 72, 694, { eol: true }),
      ];
      expect(v2(items, [rule(68, 111, 703)]).text).toBe('ab cd\nefghijk');
    });

    it('a cell gap under the rule alone is a table', () => {
      const items = [
        make('efghijk', 72, 706, { eol: true }),
        make('ab', 72, 694),
        make('cd', 97, 694, { eol: true }),
      ];
      expect(v2(items, [rule(68, 111, 703)]).text).toBe('efghijk\nab cd');
    });

    it('a 0.5 em gap inside a numerator is part of the formula', () => {
      const items = [
        make('a', 72, 706),
        make('+b', 82, 706, { eol: true }),
        make('2', 79, 694, { eol: true }),
      ];
      expect(v2(items, [rule(72, 92, 703)]).text).toBe('(a +b)/2');
    });
  });

  it('RULE_CELL_GAP: a 1.2 em gap over the rule is a cell gap', () => {
    const items = [
      make('ab', 72, 706),
      make('cd', 94, 706, { eol: true }),
      make('efghijk', 72, 694, { eol: true }),
    ];
    expect(v2(items, [rule(68, 108, 703)]).text).toBe('ab cd\nefghijk');
  });

  it('RULE_CELL_GAP: a 0.85 em gap over the rule is part of the formula', () => {
    const items = [
      make('ab', 72, 706),
      make('cd', 90.5, 706, { eol: true }),
      make('efghijk', 72, 694, { eol: true }),
    ];
    expect(v2(items, [rule(68, 108, 703)]).text).toBe('(ab cd)/efghijk');
  });

  it('RULE_ROW_LEADING: a row 0.15 em off the numerator-denominator step still makes a table', () => {
    const items = [
      make('Name', 72, 706, { eol: true }),
      make('alpha', 72, 694, { eol: true }),
      make('beta', 72, 680.5, { eol: true }),
    ];
    expect(v2(items, [rule(72, 97, 703)]).text).toBe('Name\nalpha\nbeta');
  });

  it('RULE_ROW_LEADING: a row 0.3 em off the step is no table row (the rule stays a fraction bar, as in main)', () => {
    const items = [
      make('Name', 72, 706, { eol: true }),
      make('alpha', 72, 694, { eol: true }),
      make('beta', 72, 679, { eol: true }),
    ];
    expect(v2(items, [rule(72, 97, 703)]).text).toBe('Name/alpha\nbeta');
  });

  it('OVERLINE_BASELINE: a subscript 0.45 em under its base stays under the same overline', () => {
    const items = [make('x', 72, 702), make('2', 77, 697.5, { size: 7, eol: true })];
    expect(v2(items, [{ x0: 72, x1: 80.5, y0: 708, y1: 708.5 }]).text).toContain('\\overline{x');
  });

  describe('RULE_FILL: premises spaced apart over a bar they fill are an inference rule', () => {
    // `P` and `P→Q` a quad (1 em) apart over `Q`; the bar runs `inset` past the premises at each end.
    const premises = (inset: number) =>
      v2(
        [make('P', 72, 706), make('P→Q', 87, 706, { eol: true }), make('Q', 84.5, 694, { eol: true })],
        [rule(72 - inset, 102 + inset, 703)],
      ).text;

    it('reads premises that fill the bar as a fraction', () => {
      expect(premises(0)).toBe('(P P→Q)/Q');
    });

    it('reads premises 2 em apart that fill the bar as a fraction', () => {
      const text = v2(
        [make('A', 72, 706), make('B', 97, 706, { eol: true }), make('C', 84.5, 694, { eol: true })],
        [rule(72, 102, 703)],
      ).text;
      expect(text).toBe('(A B)/C');
    });

    it('a bar 0.22 em past the premises is still filled', () => {
      expect(premises(2.2)).toBe('(P P→Q)/Q');
    });

    it('a bar 0.28 em past the premises is a table rule over cells', () => {
      expect(premises(2.8)).toBe('P P→Q\nQ');
    });
  });

  describe('a paragraph line under a display fraction, with a glyph inside the bar', () => {
    // `a/2` on a display line, then the next line at the numerator-to-denominator step under `2`: `with`, the
    // inline `b` inside the bar's columns, then `the samples`, `gap` apart.
    const read = (gap: number) =>
      v2(
        [
          make('a', 95, 706, { eol: true }),
          make('2', 95, 694, { eol: true }),
          make('with', 91 - gap - 20, 682),
          make('b', 96, 682),
          make('the samples', 101 + gap, 682, { eol: true }),
        ],
        [rule(94, 101, 703)],
      ).text.split('\n')[0];

    it('reads the fraction when the line runs on through the bar (word gaps 0.8 em)', () => {
      expect(read(8)).toBe('a/2');
    });

    it('calls the glyph a cell when cell gaps (1.1 em) set it apart', () => {
      expect(read(11)).toBe('a');
    });
  });

  describe('a fraction of two overlined parts', () => {
    // `\frac{\overline{z}}{\overline{w}}`: z and its overline over the bar, the overline of w right under the bar
    // and as long as it (w is the wider part).
    const z = make('z', 95, 709);
    const w = { ...make('w', 94, 694, { eol: true }), width: 7 };
    const overZ = rule(95, 100, 715);
    const bar = rule(94, 101, 704);
    const overW = (x0: number, x1: number) => rule(x0, x1, 700);

    it('keeps both overlines whichever of the two long rules comes first', () => {
      expect(v2([z, w], [overZ, bar, overW(94, 101)]).text).toBe('(\\overline{z})/(\\overline{w})');
      expect(v2([z, w], [overZ, overW(94, 101), bar]).text).toBe('(\\overline{z})/(\\overline{w})');
    });

    it('RULE_SAME_EDGE: an overline 0.08 em longer at each end is as long as the bar', () => {
      expect(v2([z, w], [overZ, bar, overW(93.2, 101.8)]).text).toBe('(\\overline{z})/(\\overline{w})');
    });

    it('a numerator underline shorter than the bar leaves the numerator to it', () => {
      // `\frac{\underline{abcdefghi}}{abcdefghij}`: the underline lies between the bar and the numerator's
      // baseline. (Parts longer than 8 characters, so only the rule can make the fraction.)
      const num = make('abcdefghi', 74.5, 706);
      const den = make('abcdefghij', 72, 692, { eol: true });
      expect(v2([num, den], [rule(74.5, 119.5, 704), rule(72, 122, 701.5)]).text).toBe(
        'abcdefghi/abcdefghij',
      );
      // RULE_SAME_EDGE: 0.2 em short at each end is not as long as the bar.
      expect(v2([num, den], [rule(74, 120, 704), rule(72, 122, 701.5)]).text).toBe('abcdefghi/abcdefghij');
    });

    it('leaves a fraction nested in a denominator as main read it (a bar with text between is not adjacent)', () => {
      // `q = \frac{\frac{a}{b}}{\frac{c}{d}}` at 12 pt, as pdflatex sets it: c sits too close to its bar to be
      // read as a numerator, and the outer bar with c under it lies between the c/d bar and b.
      const it8 = (str: string, x: number, y: number, width: number, eol = false) => ({
        ...make(str, x, y, { size: 7.97, eol }),
        width,
      });
      const items = [
        { ...make('q', 303.123, 470.566, { size: 11.955 }), width: 5.19 },
        { ...make('=', 312.063, 470.566, { size: 11.955 }), width: 9.105 },
        it8('a', 326.879, 484.058, 4.498),
        it8('b', 327.317, 475.229, 3.622),
        it8('c', 327.294, 467.073, 3.668),
        it8('d', 326.95, 458.243, 4.357, true),
      ];
      const bar = (x0: number, x1: number, y: number): PdfRule => ({ x0, x1, y0: y - 0.2, y1: y + 0.2 });
      const rules = [
        bar(326.879, 331.377, 482.34),
        bar(325.684, 332.573, 473.55),
        bar(326.95, 331.307, 465.35),
      ];
      expect(v2(items, rules).text).toBe('q = a/(b/dc)');
    });

    it('keeps the overline of a narrower denominator under the bar', () => {
      // `\frac{\overline{a}}{\overline{b}}`, a wider than b: the bar over b is not a fraction bar for a over b.
      const a = { ...make('a', 94, 709), width: 7 };
      const b = make('b', 95, 694, { eol: true });
      expect(v2([a, b], [rule(95, 100, 700), rule(94, 101, 715), rule(94, 101, 704)]).text).toBe(
        '(\\overline{a})/(\\overline{b})',
      );
    });
  });
});

describe('layout v2: the #282 hardening guards, one case each side', () => {
  // A single long word 0.4 em over a bar at 708.7: close enough to be a line over an underline, with no word edge
  // near the bar's ends.
  const bar = (x0: number, x1: number, y0 = 708.45): PdfRule[] => [{ x0, x1, y0, y1: y0 + 0.5 }];
  const word = (y = 712.7) => make('abcdefghijklmnopqrstuvwxyzabcdefghij', 40, y, { eol: true });
  const under = (str: string) => make(str, 72, 700, { eol: true });

  it('tableRow: a row run grown leftwards item by item past the bar is a paragraph line, not a table row', () => {
    // `hi g` alone lies inside the bar's columns; `jklm` joins only once `hi` has, and runs out past the bar.
    const fraction = [make('abc', 85, 706, { eol: true }), make('def', 85, 694, { eol: true })];
    const read = (row: PdfTextItem[]) => v2([...fraction, ...row], [rule(82, 103, 703)]).text.split('\n')[0];
    expect(read([make('jklm', 53, 682), make('hi', 83, 682), make('g', 95, 682, { eol: true })])).toBe(
      'abc/def',
    );
    expect(read([make('hi', 83, 682), make('g', 95, 682, { eol: true })])).toBe('abc');
  });

  it('UNDERLINE_DESCENDER_SURE: a line 0.34 em over the bar underlines a whole-word run', () => {
    expect(v2([word(712.1), under('abcdefgh')], bar(72, 112)).text).not.toContain('\\overline');
  });

  it('UNDERLINE_DESCENDER_SURE: a line 0.36 em over the bar leaves a whole-word run overlined', () => {
    expect(v2([word(712.3), under('abcdefgh')], bar(72, 112)).text).toContain('\\overline{abcdefgh}');
  });

  it('UNDERLINE_WORD_EDGE: a bar from 0.45 em off a word start to 0.45 em off its end is that word’s underline', () => {
    const above = (d: number) => make('xxxxxxx abcdefgh xxxxxxxxxx', 32 + d, 712.7, { eol: true });
    expect(v2([above(4.5), under('abcdefgh')], bar(72, 112)).text).not.toContain('\\overline');
    expect(v2([above(5.5), under('abcdefgh')], bar(72, 112)).text).toContain('\\overline{abcdefgh}');
  });

  it('CAPITAL: a misplaced bar over a capitalised name snaps to it; a lower-case word stays as it reads', () => {
    // The bar sits 1.5 characters left of RESET (equal-width estimates of a proportional face).
    expect(v2([word(), under('as in RESET and')], bar(94.5, 119.5)).text).toContain(
      'as in \\overline{RESET} and',
    );
    expect(v2([word(), under('as in reset and')], bar(94.5, 119.5)).text).toContain('as in reset and');
  });

  it('OVERLINE_SNAP_WIDTH: a word 0.61 of the bar snaps to it; 0.595 does not', () => {
    expect(v2([word(), under('as in RESET and')], bar(92, 133)).text).toContain(
      'as in \\overline{RESET} and',
    );
    expect(v2([word(), under('as in RESET and')], bar(92, 134)).text).toContain('as in RESET and');
  });

  it('snaps only to a word the run covers all but one character of, and only to one such word', () => {
    // RESETXY has four of seven characters under the bar; ABCD and EFGH have three each.
    expect(v2([word(), under('as in RESETXY and')], bar(94.5, 122)).text).toContain('as in RESETXY and');
    expect(v2([word(), under('x ABCD EFGH y')], bar(88, 120)).text).toContain('x ABCD EFGH y');
  });

  it('snaps only a run inside one item', () => {
    const items = [word(), make('as in RES', 72, 700), make('ET and', 117, 700, { eol: true })];
    expect(v2(items, bar(94.5, 119.5)).text).toContain('as in RESET and');
  });

  it('counts a prose line above as text after another bar overlined a word of it', () => {
    const above = make('go abcdefghijklmnopqrstuvwxyzabcdef', 40, 712.1, { eol: true });
    expect(v2([above, under('abcdefgh')], [rule(40, 50, 719.75), ...bar(72, 112)]).text).toBe(
      '\\overline{go} abcdefghijklmnopqrstuvwxyzabcdef\nabcdefgh',
    );
  });

  it('RULE_SAME_EDGE: text standing on a bar as long as the rule under it is not that rule’s line above', () => {
    // `ab` right over a bar at 701 and the rule at 700: only a bar of the same length (82) carries it.
    const read = (x1: number) =>
      v2(
        [make('ab', 72, 702, { eol: true }), make('cd', 72, 692, { eol: true })],
        [rule(72, 82, 699.75), rule(72, x1, 700.75)],
      ).text;
    expect(read(82)).toBe('ab\n\\overline{cd}');
    expect(read(78)).toBe('ab\ncd');
  });

  it('leaves the bar alone when the denominator left after the next row is off centre', () => {
    // `cd` sits on a bar of its own under `b`; `b` alone is not centred under the bar.
    const items = [
      make('ab', 95, 706, { eol: true }),
      make('b', 90, 696, { eol: true }),
      make('cd', 100, 690, { eol: true }),
    ];
    expect(v2(items, [rule(90, 110, 702.75), rule(80, 120, 684.75)]).text).toBe('ab\nb cd');
  });

  it('takes a line out of the denominator only when it is nearer the bar under it than this bar', () => {
    // `cd` is 12 under this bar: 11.5 over the bar under it is the next row, 12.5 is not.
    const items = [
      make('ab', 95, 706, { eol: true }),
      make('b', 97.5, 696.5, { eol: true }),
      make('cd', 95, 691, { eol: true }),
    ];
    const read = (y: number) => v2(items, [rule(90, 110, 702.75), rule(80, 120, y)]).text;
    expect(read(679.25)).toBe('ab/b\ncd');
    // Not the next row: `cd` stays in the denominator, so the fraction is the one line left.
    expect(read(678.25).split('\n')).toHaveLength(1);
  });

  it('PROSE: two words under the bar are prose even with a math glyph in the run', () => {
    const read = (str: string) =>
      v2([word(712.1), under(str)], bar(72, 72 + Array.from(str).length * 5)).text;
    expect(read('small text∂')).not.toContain('\\overline');
    expect(read('small t∂xt')).toContain('\\overline{small t∂xt}');
  });

  it('RULE_NESTED_MAX: a stacked denominator 0.95 em over a bar makes it a nested bar; 1.075 em does not', () => {
    const read = (ry: number) =>
      v2(
        [
          make('a', 95, 706, { eol: true }),
          make('b', 95, 694, { eol: true }),
          make('cd', 93, ry - 8, { eol: true }),
        ],
        [rule(94, 101, 703), rule(93, 103, ry)],
      ).text;
    expect(read(684.25)).toBe('a/b\ncd');
    expect(read(683.25)).toBe('a/b\n\\overline{cd}');
  });
});
