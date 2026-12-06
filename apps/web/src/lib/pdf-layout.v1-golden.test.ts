import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { layoutPage, type PdfTextItem } from './pdf-layout';

const GOLDEN = path.resolve(__dirname, '__golden__/pdf-layout-v1.golden.txt');

// Safety net for the opt-in layout v2: the default (v1) output of 300 seeded synthetic pages is frozen in a
// golden file. The file was generated from the layout code as it was before v2 existed and must never change
// unless a v1 change is intended (and then it is listed in the PR).

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const HEBREW = ['מיון', 'מיזוג', 'תרגיל', 'שלב'];
const LATIN = ['sort', 'Step', 'graph', 'the', 'value', 'tree'];
const MATH = ['x', 'n', '+', '=', '(', ')', '0', '12', '∑', '∫', '≤'];
const DASHES = ['– 2', '2020 – 2021', '5–7'];
const COMBINING = ['\u0338', '='];

type Spec = { str: string; dx: number; dy: number; size: number; rtl: boolean; font: string };

function makePage(rand: () => number): PdfTextItem[] {
  const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const items: PdfTextItem[] = [];
  const lines = 2 + Math.floor(rand() * 6);
  const hebrewPage = rand() < 0.5;
  const visual = rand() < 0.5;
  for (let l = 0; l < lines; l++) {
    const y = 700 - l * 14;
    let x = 72 + Math.floor(rand() * 40);
    const kind = Math.floor(rand() * 8);
    const specs: Spec[] = [];
    const add = (str: string, o: Partial<Spec> = {}) =>
      specs.push({
        str,
        dx: o.dx ?? (rand() < 0.5 ? 0 : 3),
        dy: o.dy ?? 0,
        size: o.size ?? 10,
        rtl: o.rtl ?? false,
        font: o.font ?? 'latin',
      });
    const count = 2 + Math.floor(rand() * 4);
    for (let k = 0; k < count; k++) {
      if (kind === 0) add(pick(LATIN));
      else if (kind === 1)
        add(pick(hebrewPage ? HEBREW : LATIN), { rtl: hebrewPage, font: hebrewPage ? 'hebrew' : 'latin' });
      else if (kind === 2) add(pick(MATH), { font: 'math' });
      else if (kind === 3) {
        add(pick(MATH), { font: 'math', dx: 0 });
        add(pick(['1', 'i', '2']), { font: 'math', size: 7, dy: rand() < 0.5 ? 4 : -1.5, dx: 0 });
      } else if (kind === 4) {
        add('T', { font: 'math' });
        add('n', { size: 7, dy: 4, dx: 0, font: 'math' });
        add('n', { size: 7, dy: -2, dx: -3.5, font: 'math' });
      } else if (kind === 5) add(pick(DASHES), { rtl: true, font: 'hebrew' });
      else if (kind === 6) add(pick(COMBINING), { font: 'math', dx: 0 });
      else {
        add(pick(HEBREW), { rtl: true, font: 'hebrew' });
        add(pick(LATIN), { dx: rand() < 0.5 ? 60 : 4 });
      }
    }
    const line: PdfTextItem[] = [];
    for (const s of specs) {
      x += s.dx;
      const width = Array.from(s.str).filter((c) => !/\p{M}/u.test(c)).length * 0.5 * s.size;
      line.push({
        str: s.str,
        rtl: s.rtl,
        x,
        y: y + s.dy,
        width,
        fontSize: s.size,
        fontName: s.font,
        eol: false,
      });
      x += width;
    }
    if (kind === 7 && !visual) line.reverse();
    const last = line[line.length - 1];
    if (last) last.eol = true;
    items.push(...line);
    // Stacked delimiter and two boxes on one baseline.
    if (rand() < 0.15) {
      items.push({ str: '∣', rtl: false, x: 300, y, width: 3, fontSize: 10.9, fontName: 'math', eol: false });
      items.push({
        str: '∣',
        rtl: false,
        x: 300,
        y: y - 6.6,
        width: 3,
        fontSize: 10.9,
        fontName: 'math',
        eol: true,
      });
    }
  }
  return items;
}

const ascii = (s: string): string =>
  s.replace(/[^\x20-\x7e\n]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

describe('layout v1 golden', () => {
  it('keeps the default output of 300 seeded pages byte-identical', async () => {
    const rand = mulberry32(0x5eed56);
    const out = Array.from({ length: 300 }, () => {
      const page = layoutPage(makePage(rand));
      return { text: page.text, mathScore: page.mathScore };
    });
    // A plain file compare, not toMatchFileSnapshot: vitest's snapshot client intermittently lost this
    // file's state in CI ("snapshot state ... is not found", #270). Regenerate with UPDATE_GOLDENS=1.
    const actual = ascii(JSON.stringify(out, null, 1));
    if (process.env.UPDATE_GOLDENS === '1') await writeFile(GOLDEN, actual);
    expect(actual, 'v1 layout output changed; run UPDATE_GOLDENS=1 if intended').toBe(
      await readFile(GOLDEN, 'utf8'),
    );
  });

  it('is deterministic', () => {
    const a = makePage(mulberry32(7));
    const b = makePage(mulberry32(7));
    expect(layoutPage(a)).toEqual(layoutPage(b));
  });
});
