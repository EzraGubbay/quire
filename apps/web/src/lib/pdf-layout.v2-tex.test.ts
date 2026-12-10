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
