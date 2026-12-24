import { describe, expect, it } from 'vitest';
import { type Convention, layoutPage, type PdfTextItem } from './pdf-layout';

// Ground truth for 8-bit Hebrew bracket conventions on pages with several fonts (#282). Each page is built from
// lines in logical order: the generator paints them the way pdflatex does (right to left, so the items arrive
// in visual order) and reads them the way pdf.js does, and layout v2 must give the logical lines back.
//
// - An 8-bit font (no ToUnicode map) shows its glyph codes as Latin-1. Classic HE8 fonts store bracket shapes
//   (a logical `(` is painted, and read, as `)`); NHE8 fonts store codes (read as `(`).
// - Footnote, heading and body sizes are fonts of their own (bitmap fonts are one Type3 font per size), so a
//   footnote or heading font often has only a lone bracket: the end of a wrapped parenthetical or a label `א)`.
// - A Unicode Hebrew font (ToUnicode map) reads as shapes, one item per word, brackets in items of their own.
// - Latin letters (math) are a font of their own and keep their order; digits keep their order too.

type Font = 'body' | 'body2' | 'small' | 'bold' | 'uni';
type Split = 'line' | 'word';
interface Page {
  name: string;
  items: PdfTextItem[];
  lines: { font: Font; text: string }[];
}

const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[' };
const SIZE: Record<Font, number> = { body: 10, body2: 10, small: 8, bold: 12, uni: 10 };
const latin1 = (s: string): string =>
  s.replace(/[א-ת]/gu, (c) => String.fromCharCode(0xe0 + (c.codePointAt(0) as number) - 0x5d0));

/** A logical line painted right to left: its units in visual order, Latin and digit runs kept whole. */
function painted(logical: string, shapes: boolean): string[] {
  const units = logical.match(/[a-z]+|\d+(?:[.,:/-]\d+)*|./gu) ?? [];
  return units.reverse().map((u) => (shapes ? (MIRROR[u] ?? u) : u));
}

/** pdf.js items for one line, right-aligned at x = 500. `word` splits items at spaces, `line` only at fonts. */
function lineItems(
  logical: string,
  font: Font,
  convention: Convention,
  y: number,
  split: Split,
): PdfTextItem[] {
  const size = SIZE[font];
  const em = size / 2;
  const units = painted(logical, font === 'uni' || convention === 'shapes');
  const runs: { latin: boolean; text: string; x: number }[] = [];
  let x = 500 - units.join('').length * em;
  for (const u of units) {
    const latin = /^[a-z]/.test(u);
    const last = runs[runs.length - 1];
    const apart =
      (split === 'word' && (u === ' ' || last?.text.endsWith(' '))) ||
      (font === 'uni' &&
        (MIRROR[u] !== undefined || (last !== undefined && MIRROR[last.text] !== undefined)));
    if (last && last.latin === latin && !apart) last.text += u;
    else runs.push({ latin, text: u, x });
    x += u.length * em;
  }
  const items: PdfTextItem[] = [];
  for (const run of runs) {
    const str = split === 'word' ? run.text.trim() : run.text;
    if (str === '') continue;
    const at = run.x + (split === 'word' ? run.text.length - run.text.trimStart().length : 0) * em;
    const base = { x: at, y, width: str.length * em, fontSize: size, eol: false };
    if (run.latin) items.push({ ...base, str, rtl: false, fontName: 'latin' });
    else if (font !== 'uni') items.push({ ...base, str: latin1(str), rtl: false, fontName: `h8-${font}` });
    else {
      // pdf.js reads an item with Hebrew in it right to left, without mirroring.
      const rtl = /[א-ת]/u.test(str);
      items.push({ ...base, str: rtl ? Array.from(str).reverse().join('') : str, rtl, fontName: 'hebrew' });
    }
  }
  (items[items.length - 1] as PdfTextItem).eol = true;
  return items;
}

function page(
  name: string,
  lines: { font: Font; text: string }[],
  convention: Convention,
  split: Split,
  body2: Convention = convention,
): Page {
  let y = 760;
  const items = lines.flatMap((l) => {
    const out = lineItems(l.text, l.font, l.font === 'body2' ? body2 : convention, y, split);
    y -= 2 * SIZE[l.font] + 10;
    return out;
  });
  return { name, items, lines };
}

const PAIRS = ['הערה (חשובה) כאן', 'ראו (x) רציפה', 'משפט 1 (קיילי המילטון) כאן', 'ראו [סעיף 2] וגם'];
const PLAIN = 'שלום עולם';
const WRAP_OPEN = 'בפרק השלישי (ראו גם';
const WRAP_CLOSE = 'במידה שווה) וגם';
const LABEL_A = 'א) מבוא';
const LABEL_B = 'ב) הערה';
const at = (font: Font, ...texts: string[]) => texts.map((text) => ({ font, text }));

/** The other lines of a page: lone brackets in a font with no pair of its own, and Unicode runs. */
const REST: [string, { font: Font; text: string }[]][] = [
  ['wrapped footnote', at('small', WRAP_OPEN, WRAP_CLOSE)],
  ['footnote label', at('small', LABEL_B)],
  ['heading label', at('bold', LABEL_A)],
  ['heading and footnote labels', [...at('bold', LABEL_A), ...at('small', LABEL_B)]],
  ['wrapped body parenthetical', at('body', 'ראו גם (בהמשך', 'ואחריו) את ההוכחה')],
  ['Unicode label', at('uni', LABEL_A)],
  ['wrapped Unicode parenthetical', at('uni', WRAP_OPEN, WRAP_CLOSE)],
  ['Unicode pair', at('uni', PAIRS[0] as string)],
  ['Unicode pair and label', at('uni', PAIRS[0] as string, LABEL_B)],
  ['Unicode label and footnote label', [...at('uni', LABEL_A), ...at('small', LABEL_B)]],
  [
    'Unicode pairs and wrapped footnote',
    [...at('uni', ...PAIRS.slice(0, 2)), ...at('small', WRAP_OPEN, WRAP_CLOSE)],
  ],
  ['footnote pair and label', [...at('small', PAIRS[0] as string, LABEL_B), ...at('bold', LABEL_A)]],
  [
    'everything',
    [
      ...at('bold', LABEL_A),
      ...at('body', 'ראו גם (בהמשך', 'ואחריו) את ההוכחה'),
      ...at('uni', LABEL_B),
      ...at('small', WRAP_OPEN, WRAP_CLOSE),
    ],
  ],
];

/** Pages whose body font shows its convention with 1-3 pairs, in each convention and item split. */
function evidencePages(): (Page & { convention: Convention })[] {
  const out: (Page & { convention: Convention })[] = [];
  for (const convention of ['shapes', 'codes'] as const) {
    for (const split of ['line', 'word'] as const) {
      for (const pairs of [1, 2, 3]) {
        for (const [tag, rest] of REST) {
          const lines = [
            ...rest.filter((l) => l.font === 'bold'),
            ...at('body', PLAIN, ...PAIRS.slice(0, pairs)),
            ...rest.filter((l) => l.font !== 'bold'),
          ];
          out.push({
            ...page(`${convention} ${split} ${pairs} pair(s): ${tag}`, lines, convention, split),
            convention,
          });
        }
      }
    }
  }
  return out;
}

const read = (p: Page): string[] => layoutPage(p.items, { version: 2 }).text.split('\n');

describe('layout v2: 8-bit Hebrew brackets on pages with several fonts (ground truth)', () => {
  const pages = evidencePages();

  it('reads every 8-bit Hebrew line right once one 8-bit font shows its convention', () => {
    const wrong: string[] = [];
    for (const p of pages) {
      const got = read(p);
      p.lines.forEach((l, i) => {
        if (l.font !== 'uni' && got[i] !== l.text) wrong.push(`${p.name} | ${l.text} | ${got[i]}`);
      });
    }
    expect(wrong).toEqual([]);
    // The table is not empty: 2 conventions x 2 splits x 3 pair counts x 13 pages.
    expect(pages).toHaveLength(156);
  });

  it('reads the Unicode Hebrew lines of a classic HE8 page right: its converted lines still vote to mirror', () => {
    const wrong: string[] = [];
    for (const p of pages.filter((q) => q.convention === 'shapes')) {
      const got = read(p);
      p.lines.forEach((l, i) => {
        if (l.font === 'uni' && got[i] !== l.text) wrong.push(`${p.name} | ${l.text} | ${got[i]}`);
      });
    }
    expect(wrong).toEqual([]);
  });

  it('reads a footnote font with only a lone bracket by the body font convention (the reported page)', () => {
    for (const convention of ['shapes', 'codes'] as const) {
      const lines = [...at('body', PAIRS[0] as string), ...at('small', 'שאלה)')];
      expect(read(page('repro', lines, convention, 'line'))).toEqual([PAIRS[0], 'שאלה)']);
    }
  });

  it('reads a line that closes one parenthetical and opens the next by the text beside its brackets', () => {
    // `…) … (…` and `א) … (…` pair up under the other reading: as the font's only evidence they must not decide it.
    // The reported page as classic HE8 paints it, then its NHE8 twin (codes: each bracket read the other way).
    for (const [one, two, three] of [
      ['(äìàù)', '(äìàù) íåìù', 'äìàù) íåìù (äìàù'],
      [')äìàù(', ')äìàù( íåìù', 'äìàù( íåìù )äìàù'],
    ]) {
      const items = [
        { str: one as string, y: 720, fontName: 'body', fontSize: 10 },
        { str: two as string, y: 705, fontName: 'body', fontSize: 10 },
        { str: three as string, y: 690, fontName: 'small', fontSize: 8 },
      ].map((it) => ({ ...it, rtl: false, x: 200, eol: true, width: (it.str.length * it.fontSize) / 2 }));
      expect(layoutPage(items, { version: 2 }).text.split('\n')).toEqual([
        '(שאלה)',
        'שלום (שאלה)',
        'שאלה) שלום (שאלה',
      ]);
    }
    for (const convention of ['shapes', 'codes'] as const) {
      for (const split of ['line', 'word'] as const) {
        // Beside Hebrew letters, beside math (an item of its own that touches the bracket), and beside nothing:
        // with no text beside it, one such line in a font gives way to a pair the other way in another font.
        for (const open of ['שאלה) שלום (שאלה', 'א) שלום (שאלה', 'שאלה x) שלום (y גם', 'שאלה ) שלום ( גם']) {
          const lines = [...at('body', PAIRS[0] as string), ...at('small', open)];
          expect(read(page('close-open', lines, convention, split))).toEqual([PAIRS[0], open]);
        }
      }
    }
  });

  it('does not read a pair holding only a mark, or nothing, that touches a word as text beside its brackets', () => {
    // `כל(!)`, `ב(*)`, `f()`: the inside neighbour is a mark, so the word outside must not count as what it encloses.
    // Raw items as classic HE8 paints them, then the NHE8 twin; and such lines outnumbering an ordinary pair.
    const raw = (strs: string[]) =>
      strs.map((str, k) => ({
        str,
        y: 720 - 15 * k,
        fontName: 'body',
        fontSize: 10,
        rtl: false,
        x: 200,
        eol: true,
        width: (str.length * 10) / 2,
      }));
    const v2 = (strs: string[]) => layoutPage(raw(strs), { version: 2 }).text.split('\n');
    expect(v2(['(!)äìàù'])).toEqual(['שאלה(!)']);
    expect(v2([')!(äìàù'])).toEqual(['שאלה(!)']);
    expect(v2(['()äìàù'])).toEqual(['שאלה()']);
    expect(v2(['(äìàù) íåìù', '(!)äìàù', 'íåìù (*)äìàù'])).toEqual([
      'שלום (שאלה)',
      'שאלה(!)',
      'שאלה(*) שלום',
    ]);
    for (const convention of ['shapes', 'codes'] as const) {
      for (const split of ['line', 'word'] as const) {
        const marks = ['כל(!) הפונקציות', 'נציב ב(*) ונקבל', 'הדפס() בסוף', 'הריבית(%) עלתה'];
        const lines = [...at('body', PAIRS[0] as string, ...marks), ...at('small', 'הערה החשובה(!) ביותר')];
        expect(read(page('marks', lines, convention, split))).toEqual(lines.map((l) => l.text));
      }
    }
  });

  it('counts a qof beside a bracket as text', () => {
    // Qof is byte 0xF7, which Latin-1 reads as `÷`, not a letter: a pair whose only text beside it is qof is backed.
    for (const split of ['line', 'word'] as const) {
      for (const [one, two] of [
        ['shapes', 'codes'],
        ['codes', 'shapes'],
      ] as const) {
        const lines = [...at('body', PAIRS[0] as string), ...at('body2', 'ראו (קצב של חלק) כאן')];
        expect(read(page('qof', lines, one, split, two))).toEqual(lines.map((l) => l.text));
      }
    }
  });

  it('still reads a lone pair beside math by its own font', () => {
    // A pair whose brackets touch only math is backed by it: a body font of the other encoding does not override it.
    for (const split of ['line', 'word'] as const) {
      for (const [one, two] of [
        ['shapes', 'codes'],
        ['codes', 'shapes'],
      ] as const) {
        const lines = [
          ...at('body', PAIRS[0] as string, PAIRS[2] as string),
          ...at('body2', PAIRS[1] as string),
        ];
        expect(read(page('math pair', lines, one, split, two))).toEqual([PAIRS[0], PAIRS[2], PAIRS[1]]);
      }
    }
  });

  it('casts the vote of an NHE8 line as main does (as read), so a Unicode line it outvotes stays as main read it', () => {
    // One NHE8 pair (as read) against one Unicode pair (mirrored): a tie, so nothing is mirrored, as on main.
    const lines = [...at('body', PAIRS[0] as string), ...at('uni', PAIRS[0] as string)];
    expect(read(page('tie', lines, 'codes', 'word'))).toEqual([PAIRS[0], 'הערה )חשובה( כאן']);
  });

  it('decides each font by its own pairs when two 8-bit fonts disagree, and leaves a third to the page vote', () => {
    for (const split of ['line', 'word'] as const) {
      for (const [one, two] of [
        ['shapes', 'codes'],
        ['codes', 'shapes'],
      ] as const) {
        const both = [...at('body', PAIRS[0] as string), ...at('body2', PAIRS[1] as string, LABEL_B)];
        expect(read(page('both', both, one, split, two))).toEqual([PAIRS[0], PAIRS[1], LABEL_B]);
        // The footnote font has no pair and the other fonts disagree: reversed only, then the page vote (one
        // line each way: a tie, nothing mirrored). Right for codes, a mirrored label for shapes, as on main.
        const third = [
          ...at('body', PAIRS[0] as string),
          ...at('body2', PAIRS[1] as string),
          ...at('small', LABEL_B),
        ];
        expect(read(page('third', third, one, split, two))[2]).toBe(one === 'codes' ? LABEL_B : 'ב( הערה');
      }
    }
  });

  it('reads a page with no pair in any 8-bit font as main does: reversed only', () => {
    // NHE8 codes are right once reversed; classic HE8 shapes need a mirror the page cannot show.
    const lines = [...at('bold', LABEL_A), ...at('small', WRAP_OPEN, WRAP_CLOSE)];
    expect(read(page('codes', lines, 'codes', 'line'))).toEqual([LABEL_A, WRAP_OPEN, WRAP_CLOSE]);
    expect(read(page('shapes', lines, 'shapes', 'line'))).toEqual([
      'א( מבוא',
      'בפרק השלישי )ראו גם',
      'במידה שווה( וגם',
    ]);
  });
});

describe('layout v2: an 8-bit Hebrew font with a maqaf or a Latin item (#233)', () => {
  /** A Hebrew line as an 8-bit font paints it: in visual order, shown as Latin-1 (the maqaf is code 206). */
  const visual = (logical: string): string =>
    latin1(Array.from(logical).reverse().join('')).replaceAll('\u05BE', '\u00CE');
  const item = (str: string, x: number, y: number, fontName = 'h8') => ({
    str,
    x,
    y,
    fontName,
    fontSize: 10,
    width: str.length * 5,
    rtl: false,
    eol: true,
  });
  const text = (items: PdfTextItem[]): string[] => layoutPage(items, { version: 2 }).text.split('\n');

  it('reads the body font of a page that has one maqaf', () => {
    const got = text([item(visual('שלום עולם'), 200, 720), item(visual('כתב\u05BEיד'), 200, 700)]);
    expect(got).toEqual(['שלום עולם', 'כתב\u05BEיד']);
  });

  it('reads the Hebrew of a font that also sets one Latin word, and leaves that word as it is', () => {
    const got = text([
      item(visual('שלום עולם רב וטוב לכולם'), 200, 720),
      item('halts', 150, 700),
      item(visual('השפה'), 200, 700),
    ]);
    expect(got).toEqual(['שלום עולם רב וטוב לכולם', 'השפה halts']);
  });

  it('drops points, keeps geresh and gershayim, and spells the ligatures in logical order', () => {
    // Codes 192-216 and 165 as pdf.js shows them, painted left to right: the logical line is reversed.
    const got = text([
      item(visual('שלום עולם'), 200, 720),
      // Points (qamats 200, shin dot 209), gershayim 216, geresh 215.
      item('\u00ED\u00E5\u00EC\u00C8\u00D1\u00F9', 200, 700),
      item('\u00EC\u00D8\u00E4\u00F6 \u00D7\u00E0', 200, 680),
      // Ligatures 212-214 (two vavs, vav-yod, two yods).
      item('\u00D6 \u00D5 \u00D4', 200, 660),
      item('\u00A5 5', 200, 640),
    ]);
    expect(got).toEqual(['שלום עולם', 'שלום', 'א׳ צה״ל', 'וו וי יי', '5 \u20AA']);
  });

  it('maps a maqaf painted as an item of its own', () => {
    const got = text([item(visual('שלום עולם'), 200, 720), item('\u00CE', 200, 700)]);
    expect(got).toEqual(['שלום עולם', '\u05BE']);
  });

  it('keeps a Latin font with many accents and more ASCII letters Latin', () => {
    const french =
      '\u00C9l\u00E8ve \u00E0 c\u00F4t\u00E9, d\u00E9j\u00E0 \u00E9t\u00E9 tr\u00E8s t\u00F4t apr\u00E8s la f\u00EAte';
    expect(text([item(french, 100, 700)])).toEqual([french]);
  });

  it('takes one ASCII letter per four Hebrew-range letters at most', () => {
    const four = '\u00E4\u00EC\u00E0\u00F9';
    // Two ASCII letters to four: Latin. One to four: Hebrew, and the ASCII item is left as it is.
    expect(text([item(four, 200, 720), item('ab', 200, 700)])).toEqual([four, 'ab']);
    expect(text([item(four, 200, 720), item('a', 200, 700)])).toEqual(['שאלה', 'a']);
  });
});
