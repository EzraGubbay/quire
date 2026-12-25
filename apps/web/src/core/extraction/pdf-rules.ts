// Thin horizontal rules read from a pdf.js operator list. TeX draws `\overline` and fraction bars, and Word draws
// its bars and table borders, as filled or stroked paths, not as text, so a text item never carries them.
// Layout v2 uses the rules to tell `S` from `\overline{S}` and to find stacked fractions. Pure: hand-built or
// real operator lists in, rules out; no pdf.js import (the caller passes `OPS`).

/** A rule's box in page user space (y grows upwards, `y0 <= y1`). */
export interface PdfRule {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** A rule is at most this tall (pt), at least this wide, and at least this many times wider than tall. */
export const RULE_MAX_HEIGHT = 2.5;
export const RULE_MIN_WIDTH = 1.5;
export const RULE_MIN_ASPECT = 3;
/** Stop collecting here: a page of table borders or hatching must not cost unbounded memory. */
export const RULE_MAX_COUNT = 4000;

export type Matrix = [number, number, number, number, number, number];
export const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

const FILL_OPS = ['fill', 'eoFill', 'fillStroke', 'eoFillStroke', 'closeFillStroke', 'closeEOFillStroke'];
const STROKE_OPS = [
  'stroke',
  'closeStroke',
  'fillStroke',
  'eoFillStroke',
  'closeFillStroke',
  'closeEOFillStroke',
];
const SKEW_EPS = 1e-3;

/**
 * The thin horizontal rules a page paints. Rotated or skewed transforms are skipped; a stroke's height includes
 * its line width. `ops` is pdf.js's `OPS` (names → numbers); an operator it lacks is never matched.
 */
export function horizontalRules(
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown>,
  ops: Record<string, number | undefined>,
): PdfRule[] {
  const set = (names: string[]) =>
    new Set(names.map((n) => ops[n]).filter((n): n is number => n !== undefined));
  const fills = set(FILL_OPS);
  const strokes = set(STROKE_OPS);
  const rules: PdfRule[] = [];
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  let lineWidth = 1;
  const saved: { ctm: Matrix; lineWidth: number }[] = [];
  for (let i = 0; i < fnArray.length && rules.length < RULE_MAX_COUNT; i++) {
    const fn = fnArray[i] as number;
    const args = argsArray[i] as unknown[] | null | undefined;
    if (fn === ops.save) {
      saved.push({ ctm, lineWidth });
    } else if (fn === ops.restore) {
      const top = saved.pop();
      if (top) ({ ctm, lineWidth } = top);
    } else if (fn === ops.transform && args) {
      ctm = multiply(ctm, Array.from(args as number[]) as Matrix);
    } else if (fn === ops.setLineWidth && args) {
      lineWidth = Number(args[0]) || 0;
    } else if (fn === ops.paintFormXObjectBegin) {
      saved.push({ ctm, lineWidth });
      const matrix = (args ?? [])[0] as ArrayLike<number> | null | undefined;
      if (matrix) ctm = multiply(ctm, Array.from(matrix) as Matrix);
    } else if (fn === ops.paintFormXObjectEnd) {
      const top = saved.pop();
      if (top) ({ ctm, lineWidth } = top);
    } else if (fn === ops.constructPath && args) {
      const paint = args[0] as number;
      const isFill = fills.has(paint);
      const isStroke = strokes.has(paint);
      const box = args[2] as ArrayLike<number> | null | undefined;
      if (!(isFill || isStroke) || !box || box.length < 4) continue;
      const [a, b, c, d, e, f] = ctm;
      if (Math.abs(b) > SKEW_EPS * Math.abs(a) || Math.abs(c) > SKEW_EPS * Math.abs(d) || a === 0 || d === 0)
        continue;
      const xa = a * (box[0] as number) + e;
      const xb = a * (box[2] as number) + e;
      const ya = d * (box[1] as number) + f;
      const yb = d * (box[3] as number) + f;
      let y0 = Math.min(ya, yb);
      let y1 = Math.max(ya, yb);
      if (isStroke) {
        const half = (lineWidth * Math.abs(d)) / 2;
        y0 -= half;
        y1 += half;
      }
      const x0 = Math.min(xa, xb);
      const x1 = Math.max(xa, xb);
      const h = y1 - y0;
      const w = x1 - x0;
      if (h <= RULE_MAX_HEIGHT && w >= RULE_MIN_WIDTH && w >= RULE_MIN_ASPECT * h)
        rules.push({ x0, x1, y0, y1 });
    }
  }
  return rules;
}
