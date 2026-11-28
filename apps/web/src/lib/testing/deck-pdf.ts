// Test-only: a 10-page synthetic lecture deck (no real document) that exercises every pdf-v2 pass through real
// pdf.js: a template background and logo on every page, a running footer and page number, a running header, a
// body-sized heading, a unique figure, tree labels, a footnote marker with and without its footnote, Symbol-font
// math, a producer that writes word spaces as control glyphs, and a plain page.
import { type TinyFontOptions, type TinyPage, type TinyRun, tinyPdf, visualRow } from './tiny-pdf';

const BODY = 12;
const SMALL = 9;

const run = (x: number, y: number, glyphs: string, size = BODY, font = 'a'): TinyRun => ({
  font,
  size,
  x,
  y,
  glyphs,
});

const BACKGROUND = { x: 0, y: 0, width: 595, height: 842 };
const LOGO = { x: 500, y: 785, width: 60, height: 40 };

/** Every page: background, logo, a body line, the running footer, and a page number alternating sides. */
function template(n: number, content: TinyRun[], extraImages: TinyPage['images'] = []): TinyPage {
  const runs: TinyRun[] = [
    run(72, 700, `Body text of slide ${n} in the deck.`),
    ...content,
    run(72, 20, 'Algorithms · Lecture 3', SMALL),
    run(n % 2 === 1 ? 72 : 520, 36, String(n), SMALL),
  ];
  if (n >= 2) runs.push(run(72, 815, 'Chapter 2: Sorting', SMALL));
  return { runs, images: [BACKGROUND, LOGO, ...(extraImages ?? [])] };
}

// Page 9: a producer that writes every word space as a control glyph.
const SPACE_GLYPHS = 'This_line_has_no_real_spaces';

const pages: TinyPage[] = [
  template(1, []),
  template(2, [run(72, 650, 'The relation ', BODY), run(160, 650, 'a p b', BODY, 'sym')]),
  template(3, [run(72, 650, 'Example', 14)]),
  template(4, [], [{ x: 100, y: 300, width: 300, height: 200 }]),
  template(5, [
    ...visualRow(72, 650, BODY, [
      { font: 'a', text: 'Break recursion' },
      { font: 'a', text: '2', size: 8, rise: 5 },
      { font: 'a', text: ' into smaller parts.' },
    ]),
    run(72, 130, '2 Proof in the appendix.', 8),
  ]),
  template(6, [
    run(300, 600, '8'),
    run(230, 570, '3'),
    run(370, 570, '10'),
    run(190, 540, '1'),
    run(270, 540, '6'),
    run(410, 540, '14'),
  ]),
  template(7, [run(72, 650, 'Example', 14)]),
  template(8, [
    ...visualRow(72, 650, BODY, [
      { font: 'a', text: 'The cost is n' },
      { font: 'a', text: '2', size: 8, rise: 5 },
      { font: 'a', text: ' in the worst case.' },
    ]),
  ]),
  template(9, [run(72, 650, SPACE_GLYPHS, BODY, 'tex')]),
  template(10, [run(72, 650, 'A plain last page.')]),
];

const fonts: Record<string, TinyFontOptions> = {
  // Word stores Symbol-font glyphs as private-use characters: a = alpha, p = less-or-equal, b = beta.
  sym: {
    fontName: 'ABCDEF+Symbol',
    toUnicode: { a: '\uF061', ' ': '\uF020', p: '\uF0A3', b: '\uF062' },
  },
  tex: { toUnicode: { _: '\u0003' } },
};

/** The deck as PDF bytes: 10 A4 pages. */
export function deckPdf(): Uint8Array {
  return tinyPdf(pages, { fonts });
}

/** What pdf-v2 writes for each page of the deck: running header/footer stripped, footnote linked, labels collapsed. */
export const DECK_TEXT_V2: string[] = [
  'Body text of slide 1 in the deck.\nAlgorithms · Lecture 3',
  'Body text of slide 2 in the deck.\nThe relation \u03B1 \u2264 \u03B2\nChapter 2: Sorting',
  'Body text of slide 3 in the deck.\nExample',
  'Body text of slide 4 in the deck.',
  'Body text of slide 5 in the deck.\nBreak recursion[2] into smaller parts.\n[2] Proof in the appendix.',
  'Body text of slide 6 in the deck.\n[diagram labels: 8, 3, 10, 1, 6, 14]',
  'Body text of slide 7 in the deck.\nExample',
  'Body text of slide 8 in the deck.\nThe cost is n^2 in the worst case.',
  'Body text of slide 9 in the deck.\nThis line has no real spaces',
  'Body text of slide 10 in the deck.\nA plain last page.',
];

/** The picture flag of each page: only the unique figure (page 4) and the tree labels (page 6). */
export const DECK_PICTURE_V2: boolean[] = [
  false,
  false,
  false,
  true,
  false,
  true,
  false,
  false,
  false,
  false,
];
