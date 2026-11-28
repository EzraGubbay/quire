// Test-only: one synthetic page per glitch shape layout v2 repairs, built with tinyPdf (no real document).
import { type TinyFontOptions, type TinyPage, type TinyRun, tinyPdf } from './tiny-pdf';

const run = (font: string, x: number, glyphs: string, size = 10, y = 700): TinyRun => ({
  font,
  size,
  x,
  y,
  glyphs,
});

/** Delimiter pieces (top, extender, bottom) centred on the text baseline. */
const pieces = (x: number, top: string, ext: string, bottom: string): TinyRun[] => [
  run('sym', x, top, 10, 710),
  run('sym', x, ext, 10, 700),
  run('sym', x, bottom, 10, 690),
];

const pages: TinyPage[] = [
  // 1. A multiplication sign whose font has no text map.
  { runs: [run('a', 72, '(3'), run('star', 85, '*'), run('b', 93, '(4 + 2) - 1)')] },
  // 2. A stretched parenthesis mapped to a control character.
  { runs: [run('c', 72, 'O#n ⋅ (N + M)#')] },
  // 3. A C keyword in a font with no text map.
  {
    runs: [run('a', 72, 'void PageRank(Graph* g,'), run('kw', 190, 'int'), run('b', 208, 'n, float* rank)')],
  },
  // 4. Big delimiters drawn from Symbol pieces.
  {
    runs: [
      run('a', 72, 'O'),
      ...pieces(77, '\uF8EB', '\uF8EC', '\uF8ED'),
      run('a', 83, 'n ⋅ (N + M)'),
      ...pieces(138, '\uF8F6', '\uF8F7', '\uF8F8'),
    ],
  },
  // 5. The digits of 10 painted around another line.
  { runs: [run('a', 72, 'Node 1'), run('a', 72, 'other line', 10, 686), run('a', 102, '0')] },
  // 6. Full-size stacked fractions.
  {
    runs: [
      run('a', 72, 'n', 10, 706),
      run('a', 72, '2', 10, 694),
      run('a', 82, '+'),
      run('a', 92, 'n', 10, 706),
      run('a', 92, '4', 10, 694),
      run('a', 102, '+'),
      run('a', 112, 'n', 10, 706),
      run('a', 112, '8', 10, 694),
    ],
  },
  // 7. A footnote number at the start of a line.
  { runs: [run('a', 72, '2', 6, 702), run('b', 76, 'Break the problem into parts.', 9)] },
];

export const GLITCH_FONTS: Record<string, TinyFontOptions> = {
  star: { toUnicode: false },
  kw: { toUnicode: false },
  c: { toUnicode: { '#': '\u0003' } },
};

export const glitchPdf = (): Uint8Array => tinyPdf(pages, { fonts: GLITCH_FONTS });

/** What the default (v1) layout makes of each page: the glitches. */
export const GLITCH_TEXT_V1 = [
  '(3 (4 + 2) - 1)',
  'On \u22C5 (N + M)',
  'void PageRank(Graph* g, n, float* rank)',
  'O\uF8EB\uF8EC\uF8EDn \u22C5 (N + M)\uF8F6\uF8F7\n\uF8F8',
  'Node 1\nother line\n0',
  'n\n2 + n4 + n8',
  '^2Break the problem into parts.',
];

/** What layout v2 makes of them. */
export const GLITCH_TEXT_V2 = [
  '(3 \uFFFD (4 + 2) - 1)',
  'O\uFFFDn \u22C5 (N + M)\uFFFD',
  'void PageRank(Graph* g, \uFFFD\uFFFD\uFFFD n, float* rank)',
  'O(n \u22C5 (N + M))',
  'Node 10\nother line',
  'n/2 + n/4 + n/8',
  '[2] Break the problem into parts.',
];
