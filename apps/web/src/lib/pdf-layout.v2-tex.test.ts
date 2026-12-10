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

describe('layout v2 on real TeX: a rule under code is an underline (#282)', () => {
  it('never overlines the plain line under underlined monospace text', () => {
    expect(lines('b3-underlined-code')).toEqual([
      'See example.com/abcde for it',
      'abcdefghijklmnopqrstuvwxyz is the line under the underlined link.',
      'See example.com/abcde for the details of it',
      'The proof of the statement is by induction on the number of terms.',
      'Run make deploy to ship it and then',
      'wait for the pipeline to finish before you merge anything else.',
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

  it('reads a one-column table under a header rule as rows: no fraction, no overline', () => {
    expect(lines('b2-one-column-table')).toEqual(['Name', 'beta', 'alfa', 'Name', 'beta', 'alfa']);
  });
});

describe('layout v2 on real TeX: overlines under a line set close above, and underlines under descenders (#282)', () => {
  it('keeps the overlines main kept in a paragraph line under a full line', () => {
    expect(lines('b4-overline-under-text')).toEqual([
      'Overlines in a paragraph: this line of text sits right above the next one, with',
      'some words to fill the line so that the closure \\overline{span(v)} and the set \\overline{Q ∩ [0, 1]} and',
      '\\overline{conv(S)} and A + B + C are all under text, and more words to fill.',
    ]);
  });

  it('reads an underline under a word with descenders as an underline, not an overline of the next line', () => {
    const text = tex('b4-underline-descender');
    expect(text).not.toContain('\\overline');
    expect(text).toContain('\nabcdefghijklmnopqrstuvwxyz is the next line');
    expect(text).toContain('\nif x is the next line');
  });
});

// Round-2 review (#282): each fixture is a page where the first rule-reading hardening read worse than main. The
// differential check in scripts/layout-v2-diff.mts runs the whole synthetic corpus against main.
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
    expect(text).toContain(
      'bound. An angle of π/2 is a right angle, and^π is half of it; then sin π/6 = 1/2',
    );
    expect(text).toContain('holds. With x = 1/3 and y = 2/3 we get x + y = 1, and the variance is σ2/n for');
    expect(text).toContain('The small ratio a/b is here and the step 1/n is there, with dy/dx too.');
  });

  it('reads σ²/(nε²) and 1/(4nε²) as fractions (main split them)', () => {
    // The `^` before σ2/nϵ2 is the script reading of the line, as main had it; main also pulled the next line's
    // `1` and `2` into the denominator.
    const text = lines('c2-inline-fractions-natural-11pt');
    expect(text).toContain('the probability of a deviation of more than ϵ is at most^σ2/nϵ2, which tends to');
    expect(text).toContain(
      'zero. For a fair coin p = 1/2 and σ^2 = 1/4, so the bound is 1/4nϵ2 here. The slope',
    );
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

  it('reads display ratios with overlined parts (main lost the fractions)', () => {
    const text = tex('c4-overlined-ratios-11pt');
    expect(text).toContain(
      '(\\overline{a})/(\\overline{b}) = \\overline{c}, (\\overline{z1})/(\\overline{z2}), (\\overline{AB})/(\\overline{CD})',
    );
    expect(text).toContain('1/(\\overline{z}) = z/(|z|2)');
    expect(text).toContain('x/(\\overline{y})');
    expect(text).toContain('Inline (\\overline{z})/(\\overline{w}) and');
  });

  it('reads ratios of overlined segments', () => {
    expect(lines('c4-segment-ratios-10pt')).toContain(
      '(\\overline{AP})/(\\overline{PB}) = (\\overline{AQ})/(\\overline{QC})',
    );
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

describe('layout v2 on real TeX: what the hardening reads better than main (#282)', () => {
  it('composes the quadratic formula and a ratio with an overlined numerator; leaves underlines', () => {
    const text = lines('c6-overlines-and-boxes-12pt');
    expect(text).toContain('x = (−b ± √\\overline{b2 − 4ac})/2a, √x + 1,');
    expect(text).toContain(
      '\\overline{z_1 + z_{2}} = \\overline{z_{1}} + \\overline{z_{2}}, \\overline{z}\\overline{z} = 1, 1/z = (\\overline{z})/(|z|2),',
    );
    expect(text).toContain('= (\\overline{z})/(\\overline{w})');
    expect(text).toContain('important word, and a longer underlined phrase with gyp descenders appear');
    // An \fbox's top rule under a line set close above still reads as an overline, as main reads it.
    expect(text).toContain('\\overline{boxed text} and E = mc^2 and x .');
  });

  it('reads a table header over its first row as rows', () => {
    const text = lines('c6-table-header-12pt');
    expect(text).toContain('Algorithm Average Worst');
    expect(text).toContain('Merge sort n log n n log n');
  });

  it('never overlines the line under underlined words', () => {
    const text = lines('c6-underlined-words-11pt');
    expect(text).toContain('¯x nearby, then plain words again on this line. Definition. A word that is');
    expect(text.join('\n')).not.toContain('\\overline{hen');
  });

  it('keeps the overlines inside display ratios of conjugates', () => {
    expect(lines('c6-conjugates-11pt')).toContain(
      'z/w = (z\\overline{w})/(|w|2), Re z = (z + \\overline{z})/2, Im z = (z − \\overline{z})/2i.',
    );
  });

  it('composes an overlined numerator over an overlined denominator round an inner fraction', () => {
    // Main read `\overline{a} (+)/d^{bc}`; the inner b/c is still not composed.
    expect(lines('c6-nested-and-tables-11pt')).toContain(
      '(x1 + y1)/(x1 − y1) = (y + x)/(y − x), (\\overline{a} + b)/(\\overline{d})^c',
    );
  });
});

// Each page below once read worse than main under some layout v2 change of #282. They pin the reading that fixed it:
// main's reading where main was right, the better reading where it was not.
describe('layout v2 on real TeX: pages a change once read worse than main (#282)', () => {
  it('keeps products of display fractions apart', () => {
    const text = lines('r3a-c01-pde-11pt');
    expect(text).toContain('(∂2u)/(∂t2) = (∂2u)/(∂x2), (∂u)/(∂t) = α (∂2u)/(∂x2).');
    expect(text).toContain('d2ψ/dx2 + Vψ = Eψ.');
    expect(text).toContain('(∂L)/(∂q˙) − (∂L)/(∂q) = 0. (1)');
  });

  it('never takes a footnote fraction across a line', () => {
    const text = lines('r3a-b30-footnotes');
    expect(text).toContain(
      '[3] Some authors write \\overline{x}_n or ˆμ; the variance estimator is s^2 = 1/(n−1) P(x_i − \\overline{x})^2.',
    );
    expect(text).toContain('[5] For example 1/7 = 0.\\overline{142857} and 1/3 = 0.3.');
  });

  it('never stacks a table cell over the row below', () => {
    const text = tex('r3a-a18-table-fracs');
    // Main read `0/14 1/34`, taking the next row's digits as denominators, and fused two variance cells.
    expect(text).not.toContain('0/14');
    expect(text).not.toContain('1/34');
    expect(text).not.toContain('2nσ4');
    expect(text.split('\n')).toContain('8/8 38/8 1');
  });

  it('keeps a filled fraction in its table row', () => {
    const text = lines('r3a-b31-heb8-notes');
    expect(text).toContain('ln x 1/x (0, ∞)');
    expect(text).toContain('2√_{\\overline{x}} [0, ∞)');
  });

  it('overlines the signals of a pin table with no rules', () => {
    expect(lines('r3a-c04-pin-table').slice(1, 5)).toEqual([
      'Pin Signal Function',
      '1 \\overline{RESET} Clears the counter',
      '2 \\overline{WRITE} Write strobe',
      '3 \\overline{ENABLE} Output enable',
    ]);
  });

  it('composes inline ratios of overlined terms', () => {
    const at12 = lines('r3a-c07-inline-ratios-12pt');
    expect(at12).toContain(
      'Sample means: x/y and (\\overline{X}n)/(Y n) and (\\overline{x}−\\overline{y})/(\\overline{x}+y).',
    );
    expect(at12).toContain('Similar triangles give AB/DE = (\\overline{BC})/(\\overline{EF}) as required.');
    expect(lines('r3a-c08-inline-ratios-11pt')).toContain(
      'Sample means: x/y and (\\overline{X}n)/(Y n) and (\\overline{x}−y)/(\\overline{x}+y).',
    );
  });

  it('composes ratios of segments and Ceva-style products', () => {
    const text = lines('r3a-b48-geometry');
    expect(text).toContain(
      '(\\overline{AB})/(\\overline{DE}) = (\\overline{BC})/(\\overline{EF}) = (\\overline{AC})/(\\overline{DF}) = k.',
    );
    expect(text).toContain('S = ((\\overline{PQ} + \\overline{RS}) · \\overline{QR})/2.');
    expect(text).toContain('at C with AB/AC = (\\overline{AC})/(\\overline{CB}) = φ.');
  });

  it('never overlines the line under an underlined word', () => {
    expect(lines('r3a-b44-ulem')).toContain(
      'is false; the correct statement is that every bounded monotone sequence',
    );
  });

  it('overlines whole signal names, set in \\mathrm or \\text', () => {
    const text = lines('r3a-b27-digital-logic-10pt');
    expect(text).toContain(
      'a write enable WE. When \\overline{RESET} is asserted the counter clears, and CLEAR',
    );
    expect(text).toContain(
      'when \\overline{READ} goes low and ends when READY is released by the device; a write',
    );
    expect(text).toContain(
      'BUSREQ has been seen. The flip-flop has outputs Q and \\overline{Q}, with \\overline{PRESET} and',
    );
  });

  it('reads one-column display fractions as main did', () => {
    expect(lines('r3b-align-10')).toContain('f(x) = (x2 − 1)/(x − 1)');
    const gather = lines('r3b-gather-10');
    expect(gather).toContain('f(x) = (x3 + 3x2 + 3x + 1)/(x + 1)');
    expect(gather).toContain('(a + b + c + d + e)/f');
    expect(lines('r3b-underbrace-10')).toContain('(a + b)/(c + d)');
  });

  it('overlines a word in text that a capital starts', () => {
    const text = lines('r3b-overline-10');
    expect(text).toContain(
      'top of the name, as in \\overline{RESET} and \\overline{WRITE} and the complement of the language',
    );
    expect(text).toContain(
      'is HALTS or \\overline{Halting} while the closure of the set is Image and the repeating',
    );
  });

  it('never stacks an underlined title under a display fraction', () => {
    const text = lines('ra-beamerish');
    expect(text).toContain('Big underlined title');
    expect(text).toContain('small text under it with z.');
    expect(text).toContain('Remark: \\overline{AB}.');
  });

  it('keeps a table row out of the denominator of the row above', () => {
    const text = lines('r3h-h20-stats-sheet-10pt');
    expect(text).toContain('Standard error s/n√');
    expect(text.some((l) => l.startsWith('z statistic z = (\\overline{x}−μ)/'))).toBe(true);
  });
});
