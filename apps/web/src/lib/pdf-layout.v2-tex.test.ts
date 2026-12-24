import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PdfRule } from '@/core/extraction/pdf-rules';
import { layoutItems } from './pdf';

// Real pdflatex output: each fixture holds what the page reader hands layout v2 for a page of a synthetic .tex
// source next to it (regenerate with scripts/tex-fixtures.mts). Hand-built items miss what real fonts do, such as
// pdf.js calling a small equal-width subset font monospace.
interface TexPage {
  items: unknown[];
  styles: Record<string, { fontFamily?: string }>;
  fontNames: Record<string, string | undefined>;
  rules: PdfRule[];
}
const FIXTURES = path.join(__dirname, '../core/extraction/__fixtures__/tex');
const tex = (name: string, page = 0): string => {
  const { pages } = JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8')) as {
    pages: TexPage[];
  };
  const p = pages[page] as TexPage;
  return layoutItems(p.items, { version: 2, styles: p.styles, fontNames: p.fontNames, rules: p.rules }).text;
};
const lines = (name: string): string[] => tex(name).split('\n');

describe('layout v2 on real TeX: glyphs from small subset fonts are not code (#282)', () => {
  // cmr7 digits, a cmsy10 minus and one msbm10 letter are each an equal-width subset font, flagged monospace.
  const text = lines('b1-mono-subset');

  it('keeps a cmsy10 minus in its numerator', () => {
    expect(text).toContain('x = (a − b)/2');
  });

  it('keeps cmr7 scripts in their fraction, as main did', () => {
    expect(text).toContain('y = n2/2');
    expect(text).toContain('z = (x1 + x2)/2');
    expect(text).toContain('w = 1/x2');
  });

  it('overlines a single msbm10 letter', () => {
    expect(text).toContain('\\overline{Q} = K');
  });

  it('reads the whole page as main did', () => {
    expect(text).toEqual([
      'A line before the display that is long enough to reach over it, so the normal skip',
      'is used here:',
      'x = (a − b)/2',
      'y = n2/2',
      'z = (x1 + x2)/2',
      'w = 1/x2',
      '\\overline{Q} = K',
      'and a line after the displays.',
    ]);
  });
});

describe('layout v2 on real TeX: a display fraction over the next paragraph line is not a table (#282)', () => {
  // After `\belowdisplayshortskip` the next line sits about one numerator-to-denominator step under the fraction.
  for (const pt of [10, 11, 12]) {
    it(`reads the fractions of a ${pt}pt document as main did`, () => {
      const text = lines(`b2-short-skip-${pt}pt`);
      expect(text.filter((l) => /^(x|S_n|z) = /.test(l))).toEqual([
        'x = a/2',
        'S_n = (n(n + 1))/2',
        'z = 1/n',
      ]);
      expect(text.join('\n')).not.toContain('\\overline');
      expect(text).toHaveLength(12);
    });
  }
});

describe('layout v2 on real TeX: overlines under a line set close above, and underlines under descenders (#282)', () => {
  it('keeps the overlines main kept in a paragraph line under a full line', () => {
    expect(lines('b4-overline-under-text')).toEqual([
      'Overlines in a paragraph: this line of text sits right above the next one, with',
      'some words to fill the line so that the closure \\overline{span(v)} and the set \\overline{Q ∩ [0, 1]} and',
      '\\overline{conv(S)} and A + B + C are all under text, and more words to fill.',
    ]);
  });

  it('keeps the line under an underline with descenders a line of its own, as main did', () => {
    expect(tex('b4-underline-descender')).toContain('\nif x is the next line');
  });
});

// Round-2 review (#282): pages where a rule-reading change once read worse than main. Each test pins main's reading
// of the page. The differential check in scripts/layout-v2-diff.mts runs the whole synthetic corpus against main.
describe('layout v2 on real TeX: a display fraction over a line with inline math is not a table (#282)', () => {
  it('reads the fraction when only an inline formula of the next line lies under the bar', () => {
    expect(lines('c1-display-math-under-11pt')).toEqual([
      'The mean is',
      'μ = (a + b)/2',
      'and the variance is given in terms of a and b as well, see below.',
    ]);
  });

  it('reads every display fraction of a page of them', () => {
    const text = lines('c1-display-then-inline-11pt');
    expect(text).toContain('μ = (a + b)/2');
    // main's (wrong) reading; see #288
    expect(text).toContain('We get (x1 + x2 + · · · + xn)/n ≥^n√x_1x_2 · · · x_n');
    expect(text).toContain('P(A | B) = (P(A ∩ B))/(P(B))');
    expect(text).toContain('z = (x − μ)/σ');
  });
});

describe('layout v2 on real TeX: inline fractions keep the em of the paragraph (#282)', () => {
  it('reads script-size fractions in a paragraph as main did', () => {
    expect(lines('c2-inline-fractions-11pt')).toEqual([
      'A fair coin lands heads with probability 1/2 and tails with probability 1/2 too.',
      'The ratio a/b is in lowest terms when the numbers are coprime, so p/q is reduced.',
      'We write dy/dx for the derivative and (∂f)/(∂x) for the partial derivative of it.',
    ]);
  });

  it('keeps sin π/6, σ²/n and a footnote fraction as main read them', () => {
    const text = lines('c2-inline-fractions-mixed-11pt');
    // main's (wrong) reading; see #288
    expect(text).toContain(
      'bound. An angle of π/2 is a right angle, and^π is half of it; then sin π/6 = 1/2',
    );
    expect(text).toContain('holds. With x = 1/3 and y = 2/3 we get x + y = 1, and the variance is σ2/n for');
    expect(text).toContain('The small ratio a/b is here and the step 1/n is there, with dy/dx too.');
  });
});

describe('layout v2 on real TeX: premises a quad apart are an inference rule, not table cells (#282)', () => {
  it('reads each rule over its full bar as a fraction', () => {
    const text = lines('c3-inference-rules-11pt');
    expect(text).toContain('(P P → Q)/Q (A B)/(A ∧ B) (Γ ⊢ e1 : τ1 Γ ⊢ e2 : τ2)/(Γ ⊢ (e1, e2) : τ1 × τ2)');
    expect(text).toContain('(Γ ⊢ f : A → B Γ ⊢ x : A)/(Γ ⊢ fx : B)');
  });

  it('reads modus ponens as a fraction', () => {
    expect(lines('c3-modus-ponens-11pt')).toEqual(['Modus ponens: (P P → Q)/Q']);
  });
});

describe('layout v2 on real TeX: a denominator keeps its own overline (#282)', () => {
  it('reads an inline ratio of conjugates', () => {
    expect(lines('c4-overlined-ratio-inline-11pt')).toEqual([
      'Inline (\\overline{z})/(\\overline{w}) is the ratio of the conjugates.',
    ]);
  });

  it('reads an inline ratio of conjugates on a page of display ratios, as main did', () => {
    expect(tex('c4-overlined-ratios-11pt')).toContain('Inline (\\overline{z})/(\\overline{w}) and');
  });
});

describe('layout v2 on real TeX: an overline over monospace text stays (#282)', () => {
  it('overlines \\texttt{RESET}', () => {
    expect(lines('c5-overline-code-11pt')).toEqual(['The pin \\overline{RESET} is active low.']);
  });

  it('overlines active-low signal names in a typewriter face', () => {
    const text = tex('c5-active-low-signals-11pt');
    expect(text).toContain(
      'The chip select \\overline{CS} and the reset line \\overline{RESET} are active low',
    );
    expect(text).toContain('has the bit \\overline{OE} at position 3');
    expect(tex('c4-overlined-ratios-11pt')).toContain(
      'The signal \\overline{enable} is the negation of enable.',
    );
  });
});

describe('layout v2 on real TeX: overlines and boxes (#282)', () => {
  it('reads an \\fbox top rule under a line set close above as an overline, as main does', () => {
    // main's (wrong) reading; see #288
    expect(lines('c6-overlines-and-boxes-12pt')).toContain('\\overline{boxed text} and E = mc^2 and x .');
  });
});

// Each page below once read worse than main under some layout v2 change of #282. They pin main's reading.
describe('layout v2 on real TeX: pages a change once read worse than main (#282)', () => {
  it('keeps products of display fractions apart', () => {
    const text = lines('r3a-c01-pde-11pt');
    expect(text).toContain('(∂2u)/(∂t2) = (∂2u)/(∂x2), (∂u)/(∂t) = α (∂2u)/(∂x2).');
    expect(text).toContain('d2ψ/dx2 + Vψ = Eψ.');
    expect(text).toContain('(∂L)/(∂q˙) − (∂L)/(∂q) = 0. (1)');
  });

  it('never takes a footnote fraction across a line', () => {
    const text = lines('r3a-b30-footnotes');
    // main's (wrong) reading; see #288
    expect(text).toContain(
      '[3] Some authors write \\overline{x}_n or ˆμ; the variance estimator is s^2 = 1/(n−1) ∑(x_i − \\overline{x})^2.',
    );
    // main's (wrong) reading; see #288
    expect(text).toContain('[5] For example 1/7 = 0.\\overline{142857} and 1/3 = 0.3.');
  });

  it('keeps a filled fraction in its table row', () => {
    const text = lines('r3a-b31-heb8-notes');
    expect(text).toContain('ln x 1/x (0, ∞)');
    // main's (wrong) reading; see #288
    expect(text).toContain('2√_{\\overline{x}} [0, ∞)');
  });

  it('reads one-column display fractions as main did', () => {
    expect(lines('r3b-align-10')).toContain('f(x) = (x2 − 1)/(x − 1)');
    const gather = lines('r3b-gather-10');
    expect(gather).toContain('f(x) = (x3 + 3x2 + 3x + 1)/(x + 1)');
    expect(gather).toContain('(a + b + c + d + e)/f');
    expect(lines('r3b-underbrace-10')).toContain('(a + b)/(c + d)');
  });
});

describe('layout v2 on real TeX: 8-bit Hebrew bitmap fonts read their brackets by the font convention (#282)', () => {
  // Both sources map the Hebrew font to its bitmap version, which has no ToUnicode map: pdf.js shows the glyph codes
  // as Latin-1 in painted (visual) order. NHE8 (babel's default since TeX Live 2023) swaps the bracket glyphs, so the
  // codes come back logical; classic HE8 stores the shapes and the author types the brackets mirrored.
  const expected = [
    'שלום עולם (בדיקה) ועוד [סוגריים] כאן.',
    'משפט 1 (קיילי המילטון): לכל מטריצה A מתקיים p_A(A) = 0 [ראו פרק 3].',
    'הפונקציה f (x) רציפה, והנקודה (1,2) במישור.',
    'א) סעיף ראשון',
  ];

  it('reads an NHE8 page (codes) with every bracket the right way round', () => {
    expect(lines('h8-nhe8-brackets')).toEqual(expected);
  });

  it('reads a classic HE8 page (shapes) with every bracket the right way round', () => {
    expect(lines('h8-he8-brackets')).toEqual(expected);
  });
});

describe('layout v2 on real TeX: 8-bit Hebrew fonts with no pair of their own (#282)', () => {
  // A heading, a footnote and the body are each a bitmap font of their own; only the body pairs its brackets. The
  // `\textsf` label is a Unicode (Type1) font. The footnote's parenthetical wraps over two lines.
  const eightBit = [
    'א) מבוא',
    'הפונקציה f (רציפה) בקטע, וגם (ראו x) בהמשך.^1',
    'משפט 1 (קיילי המילטון): לכל מטריצה A מתקיים 2.p_A(A) = 0',
    '[1] כפי שראינו (בפרק השלישי, כאשר הנגזרת חסומה בכל הקטע הפתוח והפונקציה רציפה בקצוות,',
    'המשתנים מתפלגים במידה שווה) ולכן הטענה נכונה.',
    '[2] ג) הערה קצרה על הסימון.',
  ];

  it('reads the heading and footnote fonts of a classic HE8 page by the body font convention', () => {
    const text = lines('h8-he8-fonts');
    for (const line of eightBit) expect(text).toContain(line);
    // The Unicode label's lone bracket goes by the page vote, which the converted body pairs still cast.
    expect(text).toContain('ב) הגדרות');
  });

  it('reads the heading and footnote fonts of an NHE8 page by the body font convention', () => {
    const text = lines('h8-nhe8-fonts');
    for (const line of eightBit) expect(text).toContain(line);
    // As on main: the NHE8 pairs vote as read, so the Unicode label's lone bracket is not mirrored.
    expect(text).toContain('ב( הגדרות');
  });
});

describe('layout v2 on real TeX: an 8-bit Hebrew footnote whose only pair is a misleading line (#282)', () => {
  // The footnote font's brackets are two wrapped parentheticals: its middle line closes one and opens the next, so
  // the brackets on it pair up under the other reading. The text beside them shows which way they face.
  const expected = [
    'הפונקציה f (רציפה) בקטע הסגור, וגם (ראו x) בהמשך.^1',
    'משפט 1 (קיילי המילטון): לכל מטריצה A מתקיים p_A(A) = 0.',
    'הערה (חשובה): ראו [סעיף 2] וגם (נספח א).',
    '[1] כפי שראינו (בפרק השלישי, כאשר הנגזרת חסומה בכל הקטע הפתוח והפונקציה רציפה בקצוות הקטע,',
    'המשתנים מתפלגים במידה שווה) ולכן הטענה נכונה (ראו גם את ההוכחה המלאה בנספח השני של הספר,',
    'שם מופיעים כל הפרטים הטכניים) בהמשך הפרק.',
  ];

  it('reads the footnote of a classic HE8 page with every bracket the right way round', () => {
    expect(lines('h8-he8-footnote-wraps')).toEqual(expected);
  });

  it('reads the footnote of an NHE8 page with every bracket the right way round', () => {
    expect(lines('h8-nhe8-footnote-wraps')).toEqual(expected);
  });
});

describe('layout v2 on real TeX: 8-bit Hebrew fonts that hold a maqaf, points or a Latin word (#233)', () => {
  it('reads an NHE8 page whose body font has a maqaf and a Latin word', () => {
    expect(lines('h9-nhe8-maqaf-11pt')).toEqual([
      'פרק שני סיכום הקורס',
      'סיבוכיות',
      'דוגמאות:',
      '1. המחלקה P מוכלת ב־NP.',
      '2. המחלקה L מוכלת ב־P.',
      '3. השפה {\u27E8M\u27E9 : M halts} אינה כריעה.',
      'הגדרות:',
      '1. שפה כריעה (ראו סעיף ב־3).',
      '2. המחיר הוא 5 \u20AA בלבד.',
      '3. ראשי תיבות צה״ל, סעיף א׳, וו וי יי וגם שלום.',
    ]);
  });
});

describe('layout v2 on real TeX: big operators, delimiters, radicals and calligraphic letters (#233)', () => {
  it('reads the math-extension glyphs of a pdflatex page', () => {
    // The fraction inside the big parentheses and the integral limits are still read line by line.
    expect(lines('m5-cmex-math-11pt')).toEqual([
      'The sum \u2211^n_{i=1} i^2 and the product \u220F^m_{k=1} p_k grow quickly.',
      '^n\u2211',
      'i=1',
      'i = (n(n + 1))/2',
      '\u222B_1',
      '0',
      'f(x) dx + \u22C3_j A_j',
      'Big delimiters stand around a fraction in the recurrence below:',
      'T(n) = 2T',
      '(n',
      '\\overline{2}',
      ')',
      '+ O(n)',
      'A radical over a plain sum, and another over a fraction:',
      'd = \u221A\\overline{x^2 + y^{2}}, r =',
      '\u221Aa',
      '\\overline{b}',
      'A wide tilde \u02DCX stays on its letter, and (x) keeps its brackets.',
      'Calligraphic classes N P and Poly are written in the symbol font.',
    ]);
  });
});
