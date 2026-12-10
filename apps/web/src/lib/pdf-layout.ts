// Rebuilds readable page text from positioned pdf.js text items. Pure (no pdf.js import) so it unit-tests on
// hand-built items. pdf.js only orders and spaces text *inside* one item; between items it gives content-stream
// order, which is visual left-to-right for TeX (so Hebrew lines come out run-reversed), logical for Word, and
// has an item boundary at every font change (so joining items with ' ' splits words, digits and math tokens).
// This module joins items by their geometric gap, puts right-to-left lines in logical order (UAX#9-style
// levels at item granularity), and keeps a little math structure (sub/superscripts, stacked inline fractions,
// overlaid combining marks) instead of flattening it.

import type { PdfRule } from '@/core/extraction/pdf-rules';

export interface PdfTextItem {
  /** Item text as pdf.js returns it: logical order inside the item. */
  str: string;
  /** pdf.js `dir === 'rtl'`: the item contains right-to-left characters. */
  rtl: boolean;
  /** Left end of the baseline, PDF user space (y grows upwards). */
  x: number;
  y: number;
  width: number;
  fontSize: number;
  fontName: string;
  /** pdf.js `hasEOL`: a line break follows this item. */
  eol: boolean;
  /** pdf.js style says the font is monospace (v2 only). */
  mono?: boolean;
  /** The font is Adobe's Symbol, whose characters Word maps into U+F020-F0FF (v2 only). */
  symbol?: boolean;
  /** The font is a TeX math-italic face, which never writes a real word space (v2 only). */
  mathItalic?: boolean;
  /** Already in logical order with its brackets mirrored (a converted 8-bit Hebrew run): never mirrored again. */
  logical?: boolean;
}

export interface PageLayout {
  text: string;
  /** How much formula layout the page has (scripts, fractions, limits, big operators, math symbols). */
  mathScore: number;
  /** v2 only: glyphs pdf.js could not map to text (shown as U+FFFD). */
  unmapped?: number;
  /** v2 with `lines: true` only: one entry per line of `text`, in order, with its geometry. */
  lines?: LayoutLine[];
}

/** One output line with the geometry the cross-page passes need. */
export interface LayoutLine {
  /** The line's text exactly as it appears in `PageLayout.text` (one entry per output line, same order). */
  text: string;
  /** Dominant baseline and horizontal extent (PDF user space, y grows upwards), and the line's font size. */
  y: number;
  x0: number;
  x1: number;
  fs: number;
  /** Short lines only: the boxes the line splits into (cells, node labels), in reading order. */
  segments?: { text: string; x0: number; x1: number }[];
}

/** Segments are only computed for lines at most this long (chars) and with at most this many items. */
const SEGMENT_MAX_CHARS = 48;
const SEGMENT_MAX_ITEMS = 16;

export interface LayoutOptions {
  /** 1 (default) is the original layout, unchanged; 2 is the opt-in layout with the repairs listed below. */
  version?: 1 | 2;
  /** v2 only: also return the lines with their geometry (`PageLayout.lines`). */
  lines?: boolean;
  /** v2 only: thin horizontal rules of the page (overlines, fraction bars). v1 ignores it. */
  rules?: PdfRule[];
}

/** A page whose mathScore reaches this is flagged as math-heavy (its formulas are flattened in text). */
export const MATH_HEAVY_SCORE = 20;

/** Gap (in em) from which neighbouring items may be separate words. */
const SPACE_GAP = 0.15;
/** From this gap on they always are; below it, not next to a bracket or before punctuation (italic corrections). */
const SURE_GAP = 0.2;
/** Fragments whose dominant baselines differ by less than this (in em) are one visual line. */
const SAME_LINE = 0.6;
/** An item this much smaller than the line's font, on a shifted baseline, is a sub/superscript. */
const SCRIPT_SIZE = 0.85;
const SUB_SHIFT = -0.08;
const SUP_SHIFT = 0.15;

const RTL_LETTER = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/u;
const LETTER = /\p{L}/u;
const DIGIT = /\p{Nd}/u;
const COMBINING_ONLY = /^\p{M}+$/u;
/** A combining mark with nothing before it to combine with, followed by the character it overlays. */
const LEADING_MARK = /(^|\s)(\p{M}+)([^\s\p{M}])/u;
const LEADING_MARKS = new RegExp(LEADING_MARK.source, 'gu');
const CLOSING = /^[)\]}.,;:!?%’”»]/u;
const OPENING = /[([{‘“«]$/u;
const NUMBER_SEPARATOR = /^[.,:/+\-−]$/u;
const BRACKET = /[()[\]{}]/u;
const BIG_OPERATOR = /[∑∏∐∫∬∭∮⋃⋂⨁⨂⋁⋀√]/gu;
/** Relations, quantifiers, arrows… but not plain arithmetic signs, which fill ordinary tables (3×3, −1). */
const MATH_SYMBOL = /(?![×÷±−])[^\p{ASCII}]/gu;
const IS_MATH_SYMBOL = /\p{Sm}/u;
const MIRROR: Record<string, string> = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{' };

type Role = 'sub' | 'sup';
type Dir = 'L' | 'R';
type Cls = Dir | 'EN' | 'N';

interface Item extends PdfTextItem {
  right: number;
  /** Attached to the previous item as an under/over limit (∑, ⋃, max). */
  limit?: boolean;
}

interface Line {
  /** Content order. */
  items: Item[];
  fs: number;
  y: number;
  minX: number;
  maxX: number;
}

interface Token {
  text: string;
  /** A word gap precedes the token (in the order the tokens were listed). */
  space: boolean;
  rtl: boolean;
  /** Every item is already in logical order, brackets included. */
  logical?: boolean;
  fonts: string[];
  /** v2: a footnote marker, always set apart from the text next to it. */
  marker?: boolean;
  /** Leftmost and rightmost item of the token. */
  left: Item;
  right: Item;
}

/** One unit of a line for direction resolution. Exported for tests. */
export interface Seq {
  text: string;
  cls: Cls;
  /** L only because its font never carries right-to-left text (it has no letter or digit of its own). */
  cue?: boolean;
  /** Letters in the token, for majority votes. */
  letters?: number;
  /** A word gap touches the token (so it cannot be a separator inside a number). */
  loose?: boolean;
  /** Already in logical order with its brackets mirrored: its piece is never mirrored again. */
  logical?: boolean;
}

/** A stretch of output text; `r` marks text at a right-to-left level (its brackets may need mirroring). */
export interface Piece {
  text: string;
  r: boolean;
}

interface Stats {
  scripts: number;
  stacked: number;
}

interface PageContext {
  /** Fonts that carry right-to-left text somewhere on the page. */
  rtlFonts: Set<string>;
  /** Most letters on the page are right-to-left. */
  rtlDominant: boolean;
  /** Right-to-left lines are written left-to-right in the content stream (TeX) rather than logically (Word). */
  visualOrder: boolean;
  /** Right edge of the right-to-left text block. */
  rightMargin: number;
}

const codePoints = (s: string): string[] => Array.from(s);

const NUMBER = /^\p{Nd}+(?:[.,:/]\p{Nd}+)*/u;
/** A dash pdf.js's bidi mistakes for a left-to-right letter: outside Latin-1 and the Hebrew/Arabic blocks. */
const isWideDash = (c: string): boolean => {
  const code = c.codePointAt(0) ?? 0;
  return code > 0xff && !(code >= 0x0590 && code <= 0x08ff) && /\p{Pd}/u.test(c);
};

/**
 * pdf.js's bidi types every character outside Latin-1 and the Hebrew/Arabic blocks as a strong left-to-right
 * letter — the en dash included. Inside a right-to-left item a dash therefore glues itself and the number
 * painted next to it into a "left-to-right run" that is left in visual order: "תרגיל – 2" for "תרגיל 2 –",
 * "7–5" for "5–7". Put such runs (dashes, numbers and the spaces between them, no letters) back in logical
 * order. Exported for tests.
 */
export function fixDashRuns(str: string): string {
  const chars = codePoints(str);
  if (!chars.some(isWideDash)) return str;
  let out = '';
  for (let i = 0; i < chars.length; ) {
    const tokens: string[] = [];
    let j = i;
    let end = i;
    let endTokens = 0;
    let dashes = 0;
    let numbersAfterDash = 0;
    while (j < chars.length) {
      const c = chars[j] as string;
      const number = NUMBER.exec(chars.slice(j).join(''))?.[0];
      if (number) {
        // A second number after the same dash belongs to the next run ("– 2020 2021" is "2020 – 2021").
        if (dashes > 0 && numbersAfterDash > 0) break;
        if (dashes > 0) numbersAfterDash++;
        tokens.push(number);
        j += codePoints(number).length;
      } else if (isWideDash(c)) {
        dashes++;
        numbersAfterDash = 0;
        tokens.push(c);
        j++;
      } else if (/\s/u.test(c) && dashes > 0) {
        tokens.push(c);
        j++;
        continue;
      } else {
        break;
      }
      end = j;
      endTokens = tokens.length;
    }
    if (dashes > 0 && endTokens > 1) {
      out += tokens.slice(0, endTokens).reverse().join('');
      i = end;
    } else {
      out += chars[i];
      i++;
    }
  }
  return out;
}

function dominant(items: Item[]): { fs: number; y: number } {
  const widest = (key: (it: Item) => number, pool: Item[]): number => {
    const sums = new Map<number, number>();
    let best = 0;
    let bestSum = -1;
    for (const it of pool) {
      const k = key(it);
      const sum = (sums.get(k) ?? 0) + it.width + 0.01;
      sums.set(k, sum);
      if (sum > bestSum) {
        best = k;
        bestSum = sum;
      }
    }
    return best;
  };
  const size = (it: Item) => Math.round(it.fontSize * 10) / 10;
  const fs = widest(size, items);
  return {
    fs,
    y: widest(
      (it) => Math.round(it.y * 2) / 2,
      items.filter((it) => size(it) === fs),
    ),
  };
}

function lineOf(items: Item[]): Line {
  const { fs, y } = dominant(items);
  return {
    items,
    fs,
    y,
    minX: Math.min(...items.map((it) => it.x)),
    maxX: Math.max(...items.map((it) => it.right)),
  };
}

/**
 * Visual lines in content order. pdf.js ends a line whenever the pen moves back or far up/down, which splits
 * one visual line at a stacked delimiter, an inline fraction or a limit under ∑; those pieces are put back.
 * Content order stays the backbone, so multi-column reading order is whatever the PDF had.
 */
function buildLines(items: PdfTextItem[]): Line[] {
  const fragments: Item[][] = [];
  let open: Item[] = [];
  for (const raw of items) {
    if (raw.str.trim() !== '') {
      open.push({ ...raw, str: raw.rtl ? fixDashRuns(raw.str) : raw.str, right: raw.x + raw.width });
    }
    if (raw.eol && open.length > 0) {
      fragments.push(open);
      open = [];
    }
  }
  if (open.length > 0) fragments.push(open);

  const lines: Line[] = [];
  let cur: Line | undefined;
  for (const frag of fragments) {
    const next = lineOf(frag);
    if (cur) {
      const line: Line = cur;
      const em = Math.max(line.fs, next.fs);
      const overlap = Math.min(line.maxX, next.maxX) - Math.max(line.minX, next.minX);
      if (Math.abs(line.y - next.y) <= SAME_LINE * em && overlap <= em) {
        cur = lineOf([...line.items, ...frag]);
        continue;
      }
      const last = line.items[line.items.length - 1] as Item;
      const isLimit =
        frag.every((it) => it.fontSize <= SCRIPT_SIZE * line.fs) &&
        codePoints(last.str.trim()).length <= 4 &&
        next.minX >= last.x - line.fs &&
        next.maxX <= last.right + line.fs &&
        Math.abs(next.y - line.y) <= 2 * line.fs;
      if (isLimit) {
        cur = {
          ...line,
          items: [...line.items, ...frag.map((it) => ({ ...it, limit: true }))],
          minX: Math.min(line.minX, next.minX),
          maxX: Math.max(line.maxX, next.maxX),
        };
        continue;
      }
      lines.push(line);
    }
    cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Is there a word gap between two items that are neighbours on a line? */
function gapIsSpace(a: Item, b: Item): boolean {
  const [l, r] = b.x >= a.x ? [a, b] : [b, a];
  const gap = r.x - l.right;
  const em = Math.max(a.fontSize, b.fontSize);
  if (gap >= SURE_GAP * em) return true;
  if (gap < SPACE_GAP * em) return false;
  if (l.rtl || r.rtl) return true;
  return !CLOSING.test(r.str.trimStart()) && !OPENING.test(l.str.trimEnd());
}

/**
 * Drop the second piece of a stacked delimiter (TeX builds a tall `|` from two glyphs at the same x) and put
 * an overlaid combining mark (TeX's `\not` is a zero-width U+0338 *before* the `=`) after the character it
 * covers, so the pair composes to one character (≠).
 */
function tidyItems(items: Item[], rules: Rules = V1_RULES): Item[] {
  const out: Item[] = [];
  let pending = '';
  // v2 compares with the last copy seen (kept or dropped), so a tall bar built from many copies collapses fully.
  let seen: Item | undefined;
  for (const it of items) {
    const prev = rules.v2 ? seen : out[out.length - 1];
    if (COMBINING_ONLY.test(it.str.trim())) {
      pending += it.str.trim();
      continue;
    }
    seen = it;
    if (prev && rules.duplicate(prev, it)) continue;
    if (pending) {
      const [first = '', ...rest] = codePoints(it.str);
      out.push({ ...it, str: `${first}${pending}${rest.join('')}`.normalize('NFC') });
      pending = '';
    } else if (LEADING_MARK.test(it.str)) {
      // The same overlay when pdf.js merged the mark and its base into one item ("\u0338=").
      out.push({ ...it, str: it.str.replace(LEADING_MARKS, '$1$3$2').normalize('NFC') });
    } else {
      out.push(it);
    }
  }
  if (pending && out.length > 0) {
    const last = out[out.length - 1] as Item;
    out[out.length - 1] = { ...last, str: `${last.str}${pending}`.normalize('NFC') };
  }
  return out;
}

function roleOf(it: Item, line: Line): Role | undefined {
  const shift = (it.y - line.y) / line.fs;
  if (it.limit) return shift < 0 ? 'sub' : 'sup';
  if (it.fontSize > SCRIPT_SIZE * line.fs) return undefined;
  if (shift <= SUB_SHIFT) return 'sub';
  if (shift >= SUP_SHIFT) return 'sup';
  return undefined;
}

/** The places where layout v2 differs from v1; v1 uses these exact v1 rules, so its output cannot change. */
interface Rules {
  v2: boolean;
  roleOf: (it: Item, line: Line) => Role | undefined;
  /** The second piece of a stacked delimiter. */
  duplicate: (prev: Item, it: Item) => boolean;
}

const V1_RULES: Rules = {
  v2: false,
  roleOf,
  duplicate: (prev, it) =>
    prev.str === it.str && Math.abs(prev.x - it.x) < 0.5 && Math.abs(prev.y - it.y) > 0.5,
};

interface Group {
  role?: Role;
  items: Item[];
  space: boolean;
}

const groupText = (g: Group): string =>
  g.items.map((it, i) => (i > 0 && gapIsSpace(g.items[i - 1] as Item, it) ? ' ' : '') + it.str).join('');

const extent = (g: Group): [number, number] => [
  Math.min(...g.items.map((it) => it.x)),
  Math.max(...g.items.map((it) => it.right)),
];

/** Two script groups sit on top of each other (numerator over denominator). */
function stacked(a: Group, b: Group): boolean {
  const [a0, a1] = extent(a);
  const [b0, b1] = extent(b);
  const overlap = Math.min(a1, b1) - Math.max(a0, b0);
  return overlap > 0 && overlap >= 0.5 * Math.min(a1 - a0, b1 - b0);
}

const fractionPart = (s: string): string => (/^[\p{L}\p{N}]+$/u.test(s) ? s : `(${s})`);

/** A v2 script needs something to hang on: a base to its left, or (right-to-left) to its right, or the script before it. */
function hasBase(
  span: [number, number],
  bases: Item[],
  prev: [number, number] | undefined,
  line: Line,
): boolean {
  const tol = 0.15 * line.fs;
  // TeX leaves an italic correction between a base and its script (and may paint the superscript first).
  const left = 0.5 * line.fs;
  const [x0, x1] = span;
  if (prev && (Math.abs(x0 - prev[0]) <= tol || Math.abs(x0 - prev[1]) <= tol)) return true;
  return bases.some((b) => (b.rtl ? b.x - tol <= x1 && x1 <= b.x + tol : b.x <= x0 && x0 <= b.right + left));
}

/** A superscript marker (a footnote number or sign) with nothing before it on the line. */
const FOOTNOTE_MARK = /^[\p{Nd}*\u2020\u2021\u00A7]{1,3}$/u;
/** Most letters of the line are right-to-left (a Latin word inside a Hebrew line does not make it left-to-right). */
function rtlLineOf(line: Line): boolean {
  let rtl = 0;
  let other = 0;
  for (const it of line.items) {
    for (const c of it.str) {
      if (RTL_LETTER.test(c)) rtl++;
      else if (LETTER.test(c)) other++;
    }
  }
  return rtl > other;
}
const atLineStart = (span: [number, number], line: Line): boolean =>
  rtlLineOf(line) ? span[1] >= line.maxX - 0.01 : span[0] <= line.minX + 0.01;

/** Items (in the order given) as tokens: plain items, `_x` / `^{…}` scripts and `a/b` stacked fractions. */
function tokenize(ordered: Item[], line: Line, stats: Stats, rules: Rules = V1_RULES): Token[] {
  const groups: Group[] = [];
  ordered.forEach((it, i) => {
    const role = rules.roleOf(it, line);
    const last = groups[groups.length - 1];
    if (role && last && last.role === role) last.items.push(it);
    else groups.push({ role, items: [it], space: i > 0 && gapIsSpace(ordered[i - 1] as Item, it) });
  });

  const tokens: Token[] = [];
  // v2: a space is forced after a footnote marker; `bases` are the items scripts may hang on.
  let forceSpace = false;
  let prevScript: [number, number] | undefined;
  const bases = rules.v2 ? groups.filter((g) => !g.role).flatMap((g) => g.items) : [];
  const push = (text: string, space: boolean, gs: Group[]) => {
    const items = gs.flatMap((g) => g.items);
    tokens.push({
      text,
      space: space || forceSpace,
      rtl: items.some((it) => it.rtl),
      ...(items.every((it) => it.logical) ? { logical: true } : {}),
      fonts: items.map((it) => it.fontName),
      left: items.reduce((a, b) => (b.x < a.x ? b : a)),
      right: items.reduce((a, b) => (b.right > a.right ? b : a)),
    });
    forceSpace = false;
  };
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i] as Group;
    if (!g.role) {
      push(groupText(g), g.space, [g]);
      prevScript = undefined;
      continue;
    }
    const next = groups[i + 1];
    // A stacked pair standing on its own (not hugging a base like x_i^2) is an inline fraction.
    if (next?.role && next.role !== g.role && (i === 0 || g.space) && stacked(g, next)) {
      const [num, den] = g.role === 'sup' ? [g, next] : [next, g];
      push(`${fractionPart(groupText(num))}/${fractionPart(groupText(den))}`, g.space, [g, next]);
      stats.stacked++;
      i++;
      prevScript = undefined;
      continue;
    }
    if (rules.v2 && !g.items.some((it) => it.limit)) {
      const span = extent(g);
      if (!hasBase(span, bases, prevScript, line)) {
        // No base to hang on: a footnote marker at the start of the line, otherwise plain text.
        const body = groupText(g);
        const marker = g.role === 'sup' && FOOTNOTE_MARK.test(body) && atLineStart(span, line);
        const rtlLine = rtlLineOf(line);
        push(marker ? `[${body}]` : body, g.space || (marker && rtlLine), [g]);
        if (marker) (tokens[tokens.length - 1] as Token).marker = true;
        forceSpace = marker && !rtlLine;
        prevScript = undefined;
        continue;
      }
      prevScript = span;
    }
    const body = groupText(g);
    push(`${g.role === 'sub' ? '_' : '^'}${codePoints(body).length === 1 ? body : `{${body}}`}`, false, [g]);
    if (g.items.some((it) => it.limit)) stats.stacked++;
    else stats.scripts++;
  }
  return tokens;
}

/**
 * Embedding levels for a line's tokens (UAX#9 at token granularity): W4 (a separator between two numbers),
 * W7 (a number after left-to-right text continues it), N1/N2 (neutrals take the direction both neighbours
 * agree on — numbers count as R — else the base direction). Mutates the classes of `seq`.
 */
/** UAX#9 BD16: bracket pairs stop being tracked past this nesting depth. */
const MAX_BRACKET_DEPTH = 63;

/**
 * UAX#9 N0 at token granularity: a pair of single-character brackets takes the embedding direction when a strong
 * token inside matches it (a number counts as right-to-left); when only the opposite direction is inside, it
 * takes that direction if the strong token before the pair is opposite too, else the embedding direction.
 * Only for lines written in logical order: in visual order the characters are bracket *shapes*, so pairing
 * them there is ambiguous.
 */
function resolveBrackets(seq: Seq[], base: Dir): void {
  const opposite: Dir = base === 'L' ? 'R' : 'L';
  const strongOf = (t: Seq): Dir | undefined =>
    t.cls === 'L' ? 'L' : t.cls === 'R' || t.cls === 'EN' ? 'R' : undefined;
  const isBracket = (t: Seq): boolean => t.cls === 'N' && t.text.length === 1 && BRACKET.test(t.text);
  const stack: { ch: string; at: number }[] = [];
  const pairs: [number, number][] = [];
  for (let i = 0; i < seq.length; i++) {
    const t = seq[i] as Seq;
    if (!isBracket(t)) continue;
    if (t.text === '(' || t.text === '[' || t.text === '{') {
      if (stack.length >= MAX_BRACKET_DEPTH) break;
      stack.push({ ch: t.text, at: i });
      continue;
    }
    for (let k = stack.length - 1; k >= 0; k--) {
      if ((stack[k] as { ch: string }).ch === MIRROR[t.text]) {
        pairs.push([(stack[k] as { at: number }).at, i]);
        stack.length = k;
        break;
      }
    }
  }
  pairs.sort((a, b) => a[0] - b[0]);
  for (const [open, close] of pairs) {
    let embedding = false;
    let other = false;
    for (let i = open + 1; i < close; i++) {
      const d = strongOf(seq[i] as Seq);
      if (d === base) embedding = true;
      else if (d === opposite) other = true;
    }
    let dir: Dir;
    if (embedding) dir = base;
    else if (other) {
      let context: Dir = base;
      for (let i = open - 1; i >= 0; i--) {
        const d = strongOf(seq[i] as Seq);
        if (d) {
          context = d;
          break;
        }
      }
      dir = context === opposite ? opposite : base;
    } else continue;
    (seq[open] as Seq).cls = dir;
    (seq[close] as Seq).cls = dir;
  }
}

export function resolveLevels(seq: Seq[], base: Dir, opts: { n0?: boolean } = {}): number[] {
  for (let i = 1; i < seq.length - 1; i++) {
    const t = seq[i] as Seq;
    if (t.cls !== 'N' || t.loose || !NUMBER_SEPARATOR.test(t.text)) continue;
    if (seq[i - 1]?.cls === 'EN' && seq[i + 1]?.cls === 'EN') t.cls = 'EN';
  }
  let strong: Dir = base;
  for (const t of seq) {
    if (t.cls === 'L' || t.cls === 'R') strong = t.cls;
    else if (t.cls === 'EN' && strong === 'L') t.cls = 'L';
  }
  if (opts.n0) resolveBrackets(seq, base);
  const side = (t: Seq | undefined): Dir => (!t ? base : t.cls === 'L' ? 'L' : 'R');
  for (let i = 0; i < seq.length; ) {
    if ((seq[i] as Seq).cls !== 'N') {
      i++;
      continue;
    }
    let j = i;
    while (j < seq.length && (seq[j] as Seq).cls === 'N') j++;
    const before = side(seq[i - 1]);
    const dir = before === side(seq[j]) ? before : base;
    for (let k = i; k < j; k++) (seq[k] as Seq).cls = dir;
    i = j;
  }
  return seq.map((t) => {
    if (base === 'R') return t.cls === 'R' ? 1 : 2;
    return t.cls === 'L' ? 0 : t.cls === 'EN' ? 2 : 1;
  });
}

/** A neutral item keeps its glyphs in visual order (".)" for logical ")."): reversed at an R level. */
const pieceOf = (t: Seq, level: number, neutral: boolean): Piece => {
  const r = level % 2 === 1 && !t.logical;
  return { text: r && neutral ? codePoints(t.text).reverse().join('') : t.text, r };
};

/**
 * Tokens of one line in visual (left-to-right) order → pieces in logical order: resolve the levels, then
 * undo UAX#9's L2 reversals from the lowest level up.
 */
export function visualToLogical(tokens: Seq[], base: Dir): Piece[] {
  const seq = tokens.map((t) => ({ ...t }));
  // A neutral-only tail at the visual right of a right-to-left line that is "L" only by its font (the `}.`
  // closing a TeX display that ends with Hebrew) cannot be where that line starts: keep it at the end.
  const tail: Seq[] = [];
  if (base === 'R') {
    let end = seq.length;
    while (end > 0 && ((seq[end - 1] as Seq).cue || (seq[end - 1] as Seq).text === ' ')) end--;
    const before = seq[end - 1];
    if (end < seq.length && before?.cls === 'R') {
      tail.push(...seq.splice(end).filter((t) => t.text !== ' '));
    }
  }
  if (base === 'L') {
    // A right-to-left phrase with left-to-right words inside it (TeX \text{…} in a display) is one embedding.
    const first = seq.findIndex((t) => t.cls === 'R');
    // (Not findLastIndex: the project's TypeScript lib is ES2022.)
    let last = seq.length - 1;
    while (last > first && (seq[last] as Seq).cls !== 'R') last--;
    if (last > first) {
      const span = seq.slice(first, last + 1);
      const count = (cls: Cls) => span.reduce((n, t) => n + (t.cls === cls ? (t.letters ?? 0) : 0), 0);
      if (count('R') > count('L')) {
        return [
          ...visualToLogical(seq.slice(0, first), 'L'),
          ...visualToLogical(span, 'R'),
          ...visualToLogical(seq.slice(last + 1), 'L'),
        ];
      }
    }
  }
  const neutral = seq.map((t) => t.cls === 'N');
  const levels = resolveLevels(seq, base);
  const order = seq.map((t, i) => ({ t, lv: levels[i] as number, neutral: neutral[i] as boolean }));
  const top = Math.max(0, ...levels);
  for (let lv = 1; lv <= top; lv++) {
    for (let i = 0; i < order.length; ) {
      if ((order[i] as { lv: number }).lv < lv) {
        i++;
        continue;
      }
      let j = i;
      while (j < order.length && (order[j] as { lv: number }).lv >= lv) j++;
      order.splice(i, j - i, ...order.slice(i, j).reverse());
      i = j;
    }
  }
  return [
    ...order.map((o) => pieceOf(o.t, o.lv, o.neutral)),
    ...tail.map((t) => ({ text: t.text, r: false })),
  ];
}

function classify(t: Token, ctx: PageContext): Seq {
  const letters = codePoints(t.text).filter((c) => LETTER.test(c)).length;
  if (t.rtl) return { text: t.text, cls: 'R', letters, ...(t.logical ? { logical: true } : {}) };
  if (letters > 0) return { text: t.text, cls: 'L', letters };
  // TeX sets Latin and math in fonts of their own, and math is a hard left-to-right island.
  if (ctx.visualOrder && t.fonts.every((f) => !ctx.rtlFonts.has(f))) {
    return { text: t.text, cls: 'L', cue: !DIGIT.test(t.text), letters };
  }
  return { text: t.text, cls: DIGIT.test(t.text) ? 'EN' : 'N', letters };
}

function baseDirection(seq: Seq[], line: Line, ctx: PageContext): Dir {
  const strong = seq.filter((t) => t.cls === 'L' || t.cls === 'R');
  const left = strong[0]?.cls;
  const right = strong[strong.length - 1]?.cls;
  if (left === 'R' && right === 'R') return 'R';
  if (left === 'L' && right === 'L') {
    // A paragraph line that happens to start and end with Latin/math still runs to the right margin; a
    // centred display formula does not.
    return ctx.rtlDominant && line.maxX >= ctx.rightMargin - 1.5 * line.fs ? 'R' : 'L';
  }
  return ctx.rtlDominant ? 'R' : 'L';
}

/** A right-to-left line whose items the PDF wrote left to right (TeX): sort by x, then visual → logical. */
function layoutVisualLine(items: Item[], line: Line, ctx: PageContext, stats: Stats, rules: Rules): Piece[] {
  const visual = items.map((it, i) => ({ it, i })).sort((a, b) => a.it.x - b.it.x || a.i - b.i);
  const tokens = tokenize(
    visual.map((v) => v.it),
    line,
    stats,
    rules,
  );
  const seq: Seq[] = [];
  for (const t of tokens) {
    if (t.space) seq.push({ text: ' ', cls: 'N' });
    seq.push(classify(t, ctx));
  }
  return visualToLogical(seq, baseDirection(seq, line, ctx));
}

/**
 * A right-to-left line whose items the PDF wrote in logical order (Word): the order is already right, only
 * the word gaps have to be read off the page. The gap that logically follows a token is on its trailing
 * side, or — when leaving a deeper run — on the leading side of the token that follows.
 */
function layoutLogicalLine(items: Item[], line: Line, ctx: PageContext, stats: Stats, rules: Rules): Piece[] {
  const tokens = tokenize(items, line, stats, rules);
  const gapLeft = tokens.map(() => false);
  const gapRight = tokens.map(() => false);
  const byX = tokens.map((t, i) => ({ t, i })).sort((a, b) => a.t.left.x - b.t.left.x || a.i - b.i);
  for (let k = 1; k < byX.length; k++) {
    const a = byX[k - 1] as { t: Token; i: number };
    const b = byX[k] as { t: Token; i: number };
    gapRight[a.i] = gapLeft[b.i] = gapIsSpace(a.t.right, b.t.left) || !!(a.t.marker || b.t.marker);
  }
  let ascending = 0;
  for (let i = 1; i < tokens.length; i++) {
    ascending += (tokens[i] as Token).left.x >= (tokens[i - 1] as Token).left.x ? 1 : -1;
  }
  const seq = tokens.map((t, i) => ({ ...classify(t, ctx), loose: gapLeft[i] || gapRight[i] }));
  const neutral = seq.map((t) => t.cls === 'N');
  const levels = resolveLevels(seq, ascending > 0 ? 'L' : 'R', { n0: rules.v2 });
  const odd = (i: number) => (levels[i] as number) % 2 === 1;
  const pieces: Piece[] = [];
  seq.forEach((t, i) => {
    if (i > 0) {
      const entering = (levels[i - 1] as number) <= (levels[i] as number);
      const space = entering
        ? odd(i - 1)
          ? gapLeft[i - 1]
          : gapRight[i - 1]
        : odd(i)
          ? gapRight[i]
          : gapLeft[i];
      if (space) pieces.push({ text: ' ', r: false });
    }
    pieces.push(pieceOf(t, levels[i] as number, neutral[i] as boolean));
  });
  return pieces;
}

function layoutLine(line: Line, ctx: PageContext, stats: Stats, rules: Rules = V1_RULES): Piece[] {
  const items = tidyItems(line.items, rules);
  if (!items.some((it) => it.rtl)) {
    // No right-to-left text: content order is reading order.
    const tokens = tokenize(items, line, stats, rules);
    return [{ text: tokens.map((t) => (t.space ? ' ' : '') + t.text).join(''), r: false }];
  }
  const boxes = rules.v2 ? splitBoxes(items) : [items];
  if (boxes.length > 1) return layoutBoxes(boxes, ctx, stats, rules);
  return ctx.visualOrder
    ? layoutVisualLine(items, line, ctx, stats, rules)
    : layoutLogicalLine(items, line, ctx, stats, rules);
}

function balanced(pieces: Piece[], mirror: boolean): boolean {
  const stack: string[] = [];
  for (const p of pieces) {
    for (const raw of p.text) {
      if (!BRACKET.test(raw)) continue;
      const c = mirror && p.r ? (MIRROR[raw] as string) : raw;
      if (c === '(' || c === '[' || c === '{') stack.push(c);
      else if (stack.pop() !== MIRROR[c]) return false;
    }
  }
  return stack.length === 0;
}

const render = (pieces: Piece[], mirror: boolean): string =>
  pieces
    .map((p) => (mirror && p.r ? p.text.replace(/[()[\]{}]/g, (c) => MIRROR[c] as string) : p.text))
    .join('');

function pageContext(lines: Line[]): PageContext {
  const rtlFonts = new Set<string>();
  let rtlLetters = 0;
  let otherLetters = 0;
  let ascending = 0;
  let descending = 0;
  let rightMargin = Number.NEGATIVE_INFINITY;
  for (const line of lines) {
    for (const it of line.items) {
      if (it.rtl) rtlFonts.add(it.fontName);
      for (const c of it.str) {
        if (RTL_LETTER.test(c)) rtlLetters++;
        else if (LETTER.test(c)) otherLetters++;
      }
    }
    if (!line.items.some((it) => it.rtl)) continue;
    rightMargin = Math.max(rightMargin, line.maxX);
    for (let i = 1; i < line.items.length; i++) {
      if ((line.items[i] as Item).x >= (line.items[i - 1] as Item).x) ascending++;
      else descending++;
    }
  }
  return {
    rtlFonts,
    rtlDominant: rtlLetters > otherLetters,
    visualOrder: ascending >= descending,
    rightMargin,
  };
}

/** Page text in reading order from pdf.js text items (content order, with positions). */
export function layoutPage(items: PdfTextItem[], opts: LayoutOptions = {}): PageLayout {
  if (opts.version === 2) return layoutPageV2(items, opts.lines === true, opts.rules);
  return layoutLines(buildLines(items), V1_RULES);
}

function layoutLines(lines: Line[], rules: Rules, stacked = 0, withLines = false): PageLayout {
  const ctx = pageContext(lines);
  const stats: Stats = { scripts: 0, stacked };
  const laid = lines.map((line) => layoutLine(line, ctx, stats, rules));
  // TeX stores bracket *shapes* (a "(" glyph closes a right-to-left parenthesis); Word stores the logical
  // character. Whichever reading balances more lines wins for the whole page.
  let asIs = 0;
  let mirrored = 0;
  for (const pieces of laid) {
    if (!pieces.some((p) => p.r && BRACKET.test(p.text))) continue;
    const a = balanced(pieces, false);
    const m = balanced(pieces, true);
    if (a && !m) asIs++;
    if (m && !a) mirrored++;
  }
  const rendered = laid.map((pieces) => render(pieces, mirrored > asIs).trim());
  const text = rendered.join('\n');
  const symbols = (text.match(MATH_SYMBOL) ?? []).filter((c) => IS_MATH_SYMBOL.test(c)).length;
  const bigOperators = (text.match(BIG_OPERATOR) ?? []).length;
  const out: PageLayout = { text, mathScore: stats.scripts + symbols + 3 * (stats.stacked + bigOperators) };
  if (withLines) out.lines = lines.map((line, i) => lineGeometry(line, rendered[i] as string, ctx));
  return out;
}

/** A box reads right to left when most of its lettered items do; a box without letters follows the page. */
function boxIsRtl(box: Item[], pageRtl: boolean): boolean {
  let rtl = 0;
  let other = 0;
  for (const it of box) {
    if (!/\p{L}/u.test(it.str)) continue;
    if (it.rtl) rtl++;
    else other++;
  }
  return rtl === other ? pageRtl : rtl > other;
}

function lineGeometry(line: Line, text: string, ctx: PageContext): LayoutLine {
  const out: LayoutLine = { text, y: line.y, x0: line.minX, x1: line.maxX, fs: line.fs };
  if (text.length === 0 || text.length > SEGMENT_MAX_CHARS || line.items.length > SEGMENT_MAX_ITEMS)
    return out;
  const boxes = splitBoxes(line.items);
  if (boxes.length < 2) {
    out.segments = [{ text, x0: line.minX, x1: line.maxX }];
    return out;
  }
  const segments = boxes.map((box) => {
    // Same order the box reads in: right to left when most of its words are right to left, whatever the page is.
    const rtl = boxIsRtl(box, ctx.rtlDominant);
    const sorted = box.slice().sort((a, b) => (rtl ? b.x - a.x : a.x - b.x));
    let s = '';
    sorted.forEach((it, i) => {
      const prev = sorted[i - 1];
      if (prev && gapIsSpace(prev, it)) s += ' ';
      s += it.str;
    });
    return {
      text: s.trim(),
      x0: Math.min(...box.map((it) => it.x)),
      x1: Math.max(...box.map((it) => it.right)),
    };
  });
  segments.sort((a, b) => (ctx.rtlDominant ? b.x0 - a.x0 : a.x0 - b.x0));
  out.segments = segments;
  return out;
}

/** Layout v2: the v1 pipeline plus the repairs below (each one is opt-in through `version: 2`). */
function layoutPageV2(items: PdfTextItem[], withLines = false, rules: PdfRule[] = []): PageLayout {
  const repaired = repairGlyphs(mapSymbolPua(readLatin1Hebrew(joinMathItalicRuns(items))));
  const barred = applyRules(repaired.items, rules);
  const fractions = stackFractions(barred.items);
  return {
    ...layoutLines(
      rejoinSplits(attachLeadingLimits(buildLines(fractions.items))),
      V2_RULES,
      fractions.stacked + barred.stacked,
      withLines,
    ),
    unmapped: repaired.unmapped,
  };
}

/**
 * A line set in a monospace font that behaves like code: nearly all of it is monospace, and every multi-character
 * run advances by the same typical monospace width (pdf.js calls any equal-width subset font monospace, so the
 * style flag alone is not enough). Code has no sub/superscripts: a `*` in a pointer type sits a little high.
 */
const codeLines = new WeakMap<Line, boolean>();
function isCodeLine(line: Line): boolean {
  const known = codeLines.get(line);
  if (known !== undefined) return known;
  if (!line.items.some((it) => it.mono)) {
    codeLines.set(line, false);
    return false;
  }
  let mono = 0;
  let monoLetters = 0;
  let all = 0;
  const advances: number[] = [];
  for (const it of line.items) {
    const chars = codePoints(it.str.replace(/\s/gu, '')).length;
    all += chars;
    if (!it.mono) continue;
    mono += chars;
    if (LETTER.test(it.str)) monoLetters++;
    const n = codePoints(it.str).length;
    if (n > 1 && it.fontSize > 0) advances.push(it.width / (n * it.fontSize));
  }
  let code = false;
  if (mono >= 8 && monoLetters > 0 && mono >= 0.8 * all && advances.length > 0) {
    advances.sort((x, y) => x - y);
    const median = advances[Math.floor(advances.length / 2)] as number;
    code = median >= 0.52 && median <= 0.66 && advances.every((a) => Math.abs(a - median) <= 0.06 * median);
  }
  codeLines.set(line, code);
  return code;
}

/** v2: an item is a script when it is clearly smaller than the line (under 0.8) and shifted; never in code. */
function roleOfV2(it: Item, line: Line): Role | undefined {
  if (isCodeLine(line)) return undefined;
  const shift = (it.y - line.y) / line.fs;
  if (it.limit) return shift < 0 ? 'sub' : 'sup';
  if (it.fontSize >= 0.8 * line.fs) return undefined;
  if (shift <= SUB_SHIFT) return 'sub';
  if (shift >= SUP_SHIFT) return 'sup';
  return undefined;
}

/** A single bracket or bar: the only glyph TeX and Word build tall delimiters from by stacking copies. */
const STACKABLE =
  /^[|\u2016\u2223\u2225()[\]{}\u27E8\u27E9\u2308\u2309\u230A\u230B\u23AA\u239C\u239F\u23A2\u23A5\u23A8\u23AC]$/u;

/**
 * v1 drops any repeated string at the same x on another baseline, which also drops real content (the two `n`
 * of an inline fraction, the two `1` of x_1^1). v2 drops only stacked delimiters one line height apart at most.
 */
const duplicateDelimiter = (prev: Item, it: Item): boolean => {
  const dy = Math.abs(prev.y - it.y);
  // Fake bold: the same text painted again a hair away.
  const advance = it.width / Math.max(codePoints(it.str).length, 1);
  const shadow = Math.min(0.1 * it.fontSize, 0.5 * advance || 0.1 * it.fontSize);
  if (prev.str === it.str && Math.abs(prev.x - it.x) < shadow && dy < 0.25 * it.fontSize) {
    return prev.str.trim() !== '';
  }
  return (
    prev.str === it.str &&
    STACKABLE.test(it.str) &&
    Math.abs(prev.x - it.x) < 0.5 &&
    dy > 0.5 &&
    dy <= 1.5 * Math.max(prev.fontSize, it.fontSize)
  );
};

const V2_RULES: Rules = { v2: true, roleOf: roleOfV2, duplicate: duplicateDelimiter };

// ---- v2: glyph repair -------------------------------------------------------------------------------------

/**
 * When a glyph has no text mapping pdf.js emits its character code as the character, which for low codes is a
 * control character (and a text column cannot hold those). Show it as U+FFFD instead of letting it vanish
 * silently, so a reader sees that something is missing rather than a plausible but wrong text.
 */
const CONTROL = /(?![\t\n])\p{Cc}/gu;
const HAS_CONTROL = /(?![\t\n])\p{Cc}/u;
const UNMAPPED = '\uFFFD';

/**
 * Adobe's Symbol font draws big delimiters from pieces (top, extender, middle, bottom) that pdf.js reports as
 * private-use characters. The bottom piece stands for the whole delimiter; the other pieces say nothing.
 */
const SYMBOL_PIECES: Record<string, string> = {
  '\uF8ED': '(',
  '\uF8F8': ')',
  '\uF8F0': '[',
  '\uF8FB': ']',
  '\uF8F3': '{',
  '\uF8FE': '}',
  '\uF8E8': '\u00AE',
  '\uF8E9': '\u00A9',
  '\uF8EA': '\u2122',
};
const SYMBOL_PIECE = /[\uF8E5-\uF8FE]/;
const NEEDS_REPAIR = /(?![\t\n])[\p{Cc}\uF8E5-\uF8FE]/u;
const BOTTOM_PIECE = /[\uF8ED\uF8F8\uF8F0\uF8FB\uF8F3\uF8FE]/;
const SYMBOL_PIECES_G = /[\uF8E5-\uF8FE]/g;

const wordEdge = /[\p{L}\p{Nd}]/u;
const isNarrowControl = (it: PdfTextItem): boolean =>
  it.width > 0 && it.width < 0.4 * it.fontSize && it.str.replace(CONTROL, '') === '' && it.str !== '';

/**
 * Fonts that really draw a space as a glyph with no text mapping show up as the same narrow control-only item
 * again and again between words. A control-only item counts as such a space glyph only when the same font and
 * character recur at least three times with a letter or digit on both sides; one that does not (a lone `*` or
 * `·` in a narrow font) is a missing glyph.
 */
function spaceGlyphKeys(items: PdfTextItem[]): Set<string> {
  const counts = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    const it = items[i] as PdfTextItem;
    if (!isNarrowControl(it)) continue;
    let before = i - 1;
    while (before >= 0 && (items[before] as PdfTextItem).str.trim() === '') before--;
    let after = i + 1;
    while (after < items.length && (items[after] as PdfTextItem).str.trim() === '') after++;
    const left = (items[before]?.str.trimEnd() ?? '').slice(-1);
    const right = (items[after]?.str.trimStart() ?? '').slice(0, 1);
    if (!wordEdge.test(left) || !wordEdge.test(right)) continue;
    const key = `${it.fontName}|${it.str}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, n]) => n >= 3).map(([key]) => key));
}

const INNER_CONTROL = /(?<=[\p{L}\p{Nd}])(?![\t\n])\p{Cc}(?=[\p{L}\p{Nd}])/gu;

/**
 * Some producers write a word space as a control glyph in the middle of an item ("This\u0003is"). Such a
 * character is a space only when it recurs (three or more times on the page, between letters or digits), at least
 * one item holds it twice (a real space glyph spans several words in one item; a ligature word rarely holds two),
 * and its font writes no real space anywhere on the page. pdf.js splits items at every font change, so an italic
 * word arrives alone and its font's spaces come as separate " " items: any U+0020 in an item of the font counts.
 * A font that writes real spaces is mapping something else to the control (an unmapped fi or fl ligature, say),
 * and that must stay visible as U+FFFD.
 */
function inItemSpaceKeys(items: PdfTextItem[]): Set<string> {
  const counts = new Map<string, number>();
  const repeated = new Set<string>();
  const realSpaces = new Set<string>();
  for (const it of items) {
    if (it.str.includes(' ')) realSpaces.add(it.fontName);
    if (!HAS_CONTROL.test(it.str)) continue;
    const inItem = new Map<string, number>();
    for (const m of it.str.matchAll(INNER_CONTROL)) {
      const key = `${it.fontName}|${m[0]}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      inItem.set(key, (inItem.get(key) ?? 0) + 1);
    }
    for (const [key, n] of inItem) if (n >= 2) repeated.add(key);
  }
  return new Set(
    [...counts]
      .filter(
        ([key, n]) => n >= 3 && repeated.has(key) && !realSpaces.has(key.slice(0, key.lastIndexOf('|'))),
      )
      .map(([k]) => k),
  );
}

/**
 * Word writes text set in the Symbol font as private-use characters U+F020-F0FF (the Symbol code plus 0xF000).
 * One row per sixteen codes from 0x20; 0000 is unassigned. The big-delimiter pieces map into U+F8E5-F8FE, which
 * the piece repair below handles.
 */
const SYMBOL_ROWS = [
  '0020 0021 2200 0023 2203 0025 0026 220B 0028 0029 2217 002B 002C 2212 002E 002F',
  '0030 0031 0032 0033 0034 0035 0036 0037 0038 0039 003A 003B 003C 003D 003E 003F',
  '2245 0391 0392 03A7 0394 0395 03A6 0393 0397 0399 03D1 039A 039B 039C 039D 039F',
  '03A0 0398 03A1 03A3 03A4 03A5 03C2 03A9 039E 03A8 0396 005B 2234 005D 22A5 005F',
  'F8E5 03B1 03B2 03C7 03B4 03B5 03C6 03B3 03B7 03B9 03D5 03BA 03BB 03BC 03BD 03BF',
  '03C0 03B8 03C1 03C3 03C4 03C5 03D6 03C9 03BE 03C8 03B6 007B 007C 007D 223C 0000',
  '0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000',
  '0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000',
  '20AC 03D2 2032 2264 2044 221E 0192 2663 2666 2665 2660 2194 2190 2191 2192 2193',
  '00B0 00B1 2033 2265 00D7 221D 2202 2022 00F7 2260 2261 2248 2026 F8E6 F8E7 21B5',
  '2135 2111 211C 2118 2297 2295 2205 2229 222A 2283 2287 2284 2282 2286 2208 2209',
  '2220 2207 00AE 00A9 2122 220F 221A 22C5 00AC 2227 2228 21D4 21D0 21D1 21D2 21D3',
  '25CA 27E8 00AE 00A9 2122 2211 F8EB F8EC F8ED F8EE F8EF F8F0 F8F1 F8F2 F8F3 F8F4',
  '0000 27E9 222B 2320 F8F5 2321 F8F6 F8F7 F8F8 F8F9 F8FA F8FB F8FC F8FD F8FE 0000',
];
const SYMBOL_UNICODE: number[] = SYMBOL_ROWS.join(' ')
  .split(' ')
  .map((h) => Number.parseInt(h, 16));
const SYMBOL_PUA = /[\uF020-\uF0FF]/;
const SYMBOL_PUA_G = /[\uF020-\uF0FF]/g;

/** Adobe Symbol by its BaseFont name (an optional subset prefix is ignored). Wingdings and the like never match. */
export const isSymbolFont = (name: string): boolean =>
  /^Symbol(?:MT)?(?:[,-].*)?$/i.test(name.replace(/^[A-Z]{6}\+/, ''));

/**
 * TeX math italic (Computer Modern / Latin Modern / Euler / txfonts / pxfonts) by its BaseFont name, an optional
 * subset prefix ignored. These faces add each letter's italic correction as a kern, which pdf.js reads as a
 * space inside the item (`DSP ACE`); the font never writes a real word space.
 */
export const isMathItalicFont = (name: string): boolean =>
  /^(?:CMMIB?\d+|LMMathItalic\d+-(?:Regular|Bold)|EUR[MB]\d+|[rn]?txmi\w*|[rn]?pxmi\w*|zxmi\w*)$/i.test(
    name.replace(/^[A-Z]{6}\+/, ''),
  );

/** One space between two non-space characters, not after a punctuation mark that takes a space (`x, y`). */
const FAKE_MATH_SPACE = /(?<=[^\s,;:.]) (?=\S)/g;

function joinMathItalicRuns(items: PdfTextItem[]): PdfTextItem[] {
  if (!items.some((it) => it.mathItalic && it.str.includes(' '))) return items;
  return items.map((it) =>
    it.mathItalic && it.str.includes(' ') ? { ...it, str: it.str.replace(FAKE_MATH_SPACE, '') } : it,
  );
}

// ---- v2: 8-bit Hebrew fonts shown as Latin-1 ----------------------------------------------------------------

/** ISO-8859-8 / cp1255 put the Hebrew letters at 0xE0-0xFA; a font without a ToUnicode map shows them as `à…ú`. */
const LATIN1_HEBREW = /[\u00E0-\u00FA]/gu;
const LATIN1_HEBREW_MIN_CHARS = 4;
const LATIN1_HEBREW_MIN_DISTINCT = 3;

/**
 * Visual order (as painted, left to right) → logical order: digit groups (with `.,:/-` between digits, as in
 * `1,2` or `1998-2001`) keep their order. Bracket glyphs are stored as the shapes that were painted, so
 * reversing the run also mirrors them. Local on purpose.
 */
function visualToLogicalText(visual: string): string {
  const parts = visual.match(/\p{Nd}+(?:[.,:/-]\p{Nd}+)*|[^\p{Nd}]+/gu) ?? [];
  return parts
    .reverse()
    .map((p) =>
      /^\p{Nd}/u.test(p)
        ? p
        : Array.from(p)
            .reverse()
            .map((c) => MIRROR[c] ?? c)
            .join(''),
    )
    .join('');
}

/**
 * A font whose letters are all in U+00E0-U+00FA (at least 4 of them, 3 distinct, no other letter) is an 8-bit
 * Hebrew font with no ToUnicode map: pdf.js shows its glyph codes as Latin-1, in the visual order they were
 * painted. Map them to Hebrew, put them in logical order and mark the items right-to-left. A font with any other
 * letter (`café`, `été`) is Latin and untouched.
 */
function readLatin1Hebrew(items: PdfTextItem[]): PdfTextItem[] {
  if (!items.some((it) => /[\u00E0-\u00FA]/u.test(it.str))) return items;
  const stats = new Map<string, { count: number; seen: Set<string>; other: boolean }>();
  for (const it of items) {
    const st = stats.get(it.fontName) ?? { count: 0, seen: new Set<string>(), other: false };
    for (const c of it.str) {
      if (c >= '\u00E0' && c <= '\u00FA') {
        st.count++;
        st.seen.add(c);
      } else if (LETTER.test(c)) st.other = true;
    }
    stats.set(it.fontName, st);
  }
  const hebrew = new Set<string>();
  for (const [font, st] of stats) {
    if (!st.other && st.count >= LATIN1_HEBREW_MIN_CHARS && st.seen.size >= LATIN1_HEBREW_MIN_DISTINCT) {
      hebrew.add(font);
    }
  }
  if (hebrew.size === 0) return items;
  return items.map((it) => {
    if (!hebrew.has(it.fontName)) return it;
    // An item with no Hebrew letter converts only when it is brackets and punctuation (a split-bracket line):
    // with a digit in it, it is a number like `[3, 5]`, left as main read it.
    if (!/[\u00E0-\u00FA]/u.test(it.str) && (!BRACKET.test(it.str) || DIGIT.test(it.str))) return it;
    const mapped = it.str.replace(LATIN1_HEBREW, (c) => String.fromCharCode(0x05d0 + c.charCodeAt(0) - 0xe0));
    return { ...it, str: visualToLogicalText(mapped), rtl: true, logical: true };
  });
}

function mapSymbolPua(items: PdfTextItem[]): PdfTextItem[] {
  if (!items.some((it) => it.symbol && SYMBOL_PUA.test(it.str))) return items;
  return items.map((it) =>
    it.symbol && SYMBOL_PUA.test(it.str)
      ? {
          ...it,
          str: it.str.replace(SYMBOL_PUA_G, (c) => {
            const mapped = SYMBOL_UNICODE[c.charCodeAt(0) - 0xf020];
            return mapped ? String.fromCharCode(mapped) : c;
          }),
        }
      : it,
  );
}

function repairGlyphs(items: PdfTextItem[]): { items: PdfTextItem[]; unmapped: number } {
  let unmapped = 0;
  let touched = false;
  const spaces = items.some(isNarrowControl) ? spaceGlyphKeys(items) : new Set<string>();
  const inner = items.some((it) => HAS_CONTROL.test(it.str)) ? inItemSpaceKeys(items) : new Set<string>();
  const out = items.map((it) => {
    if (!NEEDS_REPAIR.test(it.str)) return it;
    touched = true;
    const hasControl = HAS_CONTROL.test(it.str);
    const hasPiece = SYMBOL_PIECE.test(it.str);
    if (!hasControl && !hasPiece) return it;
    // A zero-width control glyph is pdf.js's stand-in for a space-like glyph, not missing content; so is a
    // narrow one that recurs between words (see spaceGlyphKeys).
    if (hasControl && it.str.replace(CONTROL, '') === '') {
      if (it.width === 0 || spaces.has(`${it.fontName}|${it.str}`)) return { ...it, str: '' };
    }
    let str =
      hasControl && inner.size > 0
        ? it.str.replace(INNER_CONTROL, (c) => (inner.has(`${it.fontName}|${c}`) ? ' ' : c))
        : it.str;
    str = str.replace(CONTROL, () => {
      unmapped++;
      return UNMAPPED;
    });
    if (hasPiece) str = str.replace(SYMBOL_PIECES_G, (c) => SYMBOL_PIECES[c] ?? '');
    return { ...it, str };
  });
  return touched ? { items: centrePieces(out, items), unmapped } : { items, unmapped };
}

/**
 * The bottom piece of a stacked delimiter sits about a line below the text it belongs to. Put the surviving
 * delimiter at the middle of its pieces' heights so it stays on the line of the text it brackets.
 */
function centrePieces(repaired: PdfTextItem[], original: PdfTextItem[]): PdfTextItem[] {
  const pieces = original
    .map((it, i) => ({ it, i }))
    .filter(({ it }) => it.str.length === 1 && SYMBOL_PIECE.test(it.str))
    .sort((a, b) => a.it.x - b.it.x || b.it.y - a.it.y);
  if (pieces.length < 2) return repaired;
  const out = repaired.slice();
  let cluster: typeof pieces = [];
  const flush = () => {
    if (cluster.length > 1) {
      const mid = cluster.reduce((sum, p) => sum + p.it.y, 0) / cluster.length;
      for (const p of cluster) {
        const kept = out[p.i] as PdfTextItem;
        if (kept.str !== '') out[p.i] = { ...kept, y: mid };
      }
    }
    cluster = [];
  };
  for (const p of pieces) {
    const last = cluster[cluster.length - 1];
    if (
      last &&
      (Math.abs(last.it.x - p.it.x) >= 0.5 * p.it.fontSize || last.it.y - p.it.y > 1.2 * p.it.fontSize)
    ) {
      flush();
    }
    cluster.push(p);
    // The bottom piece ends a delimiter: the next piece at this x belongs to another one.
    if (BOTTOM_PIECE.test(p.it.str)) flush();
  }
  flush();
  return out;
}

// ---- v2: an upper limit painted before its big operator ----------------------------------------------------

/** A small line (all items at most this share of the operator line's size) over a big operator is its upper limit. */
const LIMIT_SIZE = 0.85;
const LIMIT_MAX_CHARS = 4;
const LIMIT_ABOVE_MIN = 0.5;
const LIMIT_ABOVE_MAX = 2;
const LIMIT_CENTRE = 0.5;
const SINGLE_BIG_OPERATOR = /^[∑∏∐∫∬∭∮⋃⋂⨁⨂⋁⋀]$/u;

/**
 * TeX paints a limit box from the top: `\sum_{i=1}^{n}` arrives as `n`, `∑`, `i=1`, so the upper limit comes out
 * as a line of its own before the operator's line, which then looks like a fraction. Put such a small line back
 * after its operator as a limit (the lower limit already attaches that way).
 */
function attachLeadingLimits(lines: Line[]): Line[] {
  const out: Line[] = [];
  for (let i = 0; i < lines.length; i++) {
    const small = lines[i] as Line;
    const next = lines[i + 1];
    if (next && small.items.every((it) => !it.limit && it.fontSize <= LIMIT_SIZE * next.fs)) {
      const chars = small.items.reduce((n, it) => n + codePoints(it.str.trim()).length, 0);
      const above = small.y - next.y;
      const centre = (small.minX + small.maxX) / 2;
      const at =
        chars <= LIMIT_MAX_CHARS
          ? next.items.findIndex((it) => {
              const t = it.str.trim();
              return (
                SINGLE_BIG_OPERATOR.test(t) &&
                !it.limit &&
                centre >= it.x - LIMIT_CENTRE * next.fs &&
                centre <= it.right + LIMIT_CENTRE * next.fs
              );
            })
          : -1;
      if (at >= 0 && above >= LIMIT_ABOVE_MIN * next.fs && above <= LIMIT_ABOVE_MAX * next.fs) {
        const items = [
          ...next.items.slice(0, at + 1),
          ...small.items.map((it) => ({ ...it, limit: true })),
          ...next.items.slice(at + 1),
        ];
        out.push({
          ...next,
          items,
          minX: Math.min(small.minX, next.minX),
          maxX: Math.max(small.maxX, next.maxX),
        });
        i++;
        continue;
      }
    }
    out.push(small);
  }
  return out;
}

// ---- v2: rejoin a word split across the content order --------------------------------------------------------

/** The character at the `side` edge of an item as it is drawn (a right-to-left string is logical: its first character is at the right). */
function edgeChar(it: Item, side: 'left' | 'right'): string {
  const chars = codePoints(it.str.trim());
  return (side === 'right') === it.rtl ? (chars[0] ?? '') : (chars[chars.length - 1] ?? '');
}

const sameKind = (a: string, b: string): boolean =>
  (LETTER.test(a) && LETTER.test(b)) || (DIGIT.test(a) && DIGIT.test(b));

/**
 * One visual line can reach the content stream in pieces with other lines painted in between ("1" of 10, then
 * the next line, then "0"; "Lab" ... "el"). buildLines only merges consecutive fragments. Put such pieces back
 * together when a later line sits on the baseline of an earlier one and touches one end of it, letter to
 * letter or digit to digit. Two columns never qualify: their gap is far above a third of an em.
 */
function rejoinSplits(lines: Line[]): Line[] {
  let current = lines;
  // Baselines are bucketed in a fixed unit for the page (half the median font size) and searched one bucket
  // either way, so lines of slightly different sizes still meet.
  const sizes = lines.map((l) => l.fs).sort((a, b) => a - b);
  const unit = 0.5 * (sizes[Math.floor(sizes.length / 2)] ?? 10);
  for (let pass = 0; pass < 4; pass++) {
    const out: Line[] = [];
    // Earlier lines by baseline (in half-em steps), so the search stays close to linear.
    const buckets = new Map<number, number[]>();
    const keyOf = (l: Line) => Math.round(l.y / unit);
    const register = (l: Line, at: number) => {
      const k = keyOf(l);
      const list = buckets.get(k);
      if (list) list.push(at);
      else buckets.set(k, [at]);
    };
    let merged = false;
    for (const b of current) {
      let joined = false;
      for (let d = -1; d <= 1 && !joined; d++) {
        for (const at of buckets.get(keyOf(b) + d) ?? []) {
          const a = out[at] as Line;
          const together = joinTouching(a, b);
          if (!together) continue;
          out[at] = together;
          register(together, at);
          joined = merged = true;
          break;
        }
      }
      if (!joined) {
        out.push(b);
        register(b, out.length - 1);
      }
    }
    current = out;
    if (!merged) break;
  }
  return current;
}

function joinTouching(a: Line, b: Line): Line | undefined {
  const em = Math.max(a.fs, b.fs);
  if (Math.abs(a.y - b.y) >= SAME_LINE * em || Math.abs(a.fs - b.fs) > 0.1 * em) return undefined;
  const near = (gap: number) => gap >= -0.1 * em && gap < 0.3 * em;
  const edge = (l: Line, side: 'left' | 'right'): Item =>
    l.items.reduce((p, q) => (side === 'left' ? (q.x < p.x ? q : p) : q.right > p.right ? q : p));
  const bOnRight = near(b.minX - a.maxX);
  const bOnLeft = !bOnRight && near(a.minX - b.maxX);
  if (!bOnRight && !bOnLeft) return undefined;
  const [left, right] = bOnRight ? [a, b] : [b, a];
  const l = edgeChar(edge(left, 'right'), 'right');
  const r = edgeChar(edge(right, 'left'), 'left');
  if (!sameKind(l, r)) return undefined;
  // Right-to-left letters are read from the right: the leftmost piece comes last.
  const logical = RTL_LETTER.test(l) && RTL_LETTER.test(r);
  return lineOf(logical ? [...right.items, ...left.items] : [...left.items, ...right.items]);
}

// ---- v2: boxes on one baseline of a right-to-left line -------------------------------------------------------

/**
 * Cells and boxes that merely share a baseline (a table row, a caption box next to a Hebrew box) are not one
 * run of text, but resolving them as one paragraph glues them in the wrong order. Cut a line at gaps of 1.5 em,
 * or 0.8 em where the font size jumps by a quarter. Limits stay with the item above or below which they sit.
 */
function splitBoxes(items: Item[]): Item[][] {
  const flow = items.filter((it) => !it.limit).sort((a, b) => a.x - b.x);
  if (flow.length < 2) return [items];
  const edges: { x0: number; x1: number }[] = [];
  let reach = Number.NEGATIVE_INFINITY;
  let prev: Item | undefined;
  for (const it of flow) {
    if (prev) {
      const gap = it.x - reach;
      const em = Math.max(prev.fontSize, it.fontSize);
      const jump = Math.max(prev.fontSize, it.fontSize) / Math.min(prev.fontSize, it.fontSize);
      if (gap >= 1.5 * em || (gap >= 0.8 * em && jump >= 1.25)) edges.push({ x0: it.x, x1: it.right });
      else
        (edges[edges.length - 1] as { x1: number }).x1 = Math.max(it.right, edges[edges.length - 1]?.x1 ?? 0);
    } else {
      edges.push({ x0: it.x, x1: it.right });
    }
    reach = Math.max(reach, it.right);
    prev = it;
  }
  if (edges.length < 2) return [items];
  const boxOf = (it: Item): number => {
    const mid = (it.x + it.right) / 2;
    let best = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    edges.forEach((e, i) => {
      const dist = mid < e.x0 ? e.x0 - mid : mid > e.x1 ? mid - e.x1 : 0;
      if (dist < bestDist) {
        best = i;
        bestDist = dist;
      }
    });
    return best;
  };
  const boxes: Item[][] = edges.map(() => []);
  for (const it of items) (boxes[boxOf(it)] as Item[]).push(it);
  return boxes.filter((b) => b.length > 0);
}

/** Each box is laid out on its own (so it gets its own base direction), then the boxes follow in reading order. */
function layoutBoxes(boxes: Item[][], ctx: PageContext, stats: Stats, rules: Rules): Piece[] {
  // A line that is mostly right-to-left reads right to left whatever the page is; otherwise the page decides.
  const ordered = ctx.rtlDominant || rtlLineOf(lineOf(boxes.flat())) ? boxes.slice().reverse() : boxes;
  const pieces: Piece[] = [];
  for (const items of ordered) {
    const line = lineOf(items);
    if (pieces.length > 0) pieces.push({ text: ' ', r: false });
    if (!items.some((it) => it.rtl)) {
      const tokens = tokenize(items, line, stats, rules);
      pieces.push({ text: tokens.map((t) => (t.space ? ' ' : '') + t.text).join(''), r: false });
    } else if (ctx.visualOrder) {
      pieces.push(...layoutVisualLine(items, line, ctx, stats, rules));
    } else {
      pieces.push(...layoutLogicalLine(items, line, ctx, stats, rules));
    }
  }
  return pieces;
}

// ---- v2: overlines and fraction bars from the page's thin rules -----------------------------------------------

/** A rule's numerator sits this far above it (em), at least `RULE_ABOVE_MIN`, and the denominator this far below. */
const RULE_ABOVE_MIN = 0.25;
const RULE_ABOVE_MAX = 1.3;
const RULE_BELOW_MIN = 0.3;
const RULE_BELOW_MAX = 1.4;
/** Both sides of a fraction fit inside the rule by this much (em) and are centred on it by this much. */
const RULE_FIT = 0.3;
const RULE_CENTRE = 0.4;
/** A rule may be at most this much (em) wider than the wider side of its fraction. */
const RULE_SLACK = 1;
/** Numerator and denominator parts at least this far apart (em) are separate words. */
const RULE_PART_GAP = 0.2;
/** An overline's characters sit this far below the rule (em), cover this share of it and it overhangs this much. */
const OVERLINE_BELOW_MIN = 0.5;
const OVERLINE_BELOW_MAX = 1.2;
const OVERLINE_COVER = 0.8;
const OVERLINE_OVERHANG = 0.3;
const OVERLINE_MAX_EM = 15;
/** Text this close above a rule (em) makes it an underline. */
const UNDERLINE_REACH = 0.25;
/**
 * Text this close above a rule (em) makes it an underline too (TeX's `\underline` sits under the descenders),
 * unless the run under it is short or not plain text: an overline under a line set close above it. A
 * cap-height or bracket-height bar under a paragraph line is about as far below that line as an underline is
 * below descenders, so only the run under the bar tells them apart.
 */
const UNDERLINE_DESCENDER_REACH = 0.45;
const OVERLINE_SHORT_RUN = 4;
/** Text above a rule at most this far (em) is underlined however the run under the rule looks. */
const UNDERLINE_DESCENDER_SURE = 0.35;
/** An underline's ends are this close (em) to word edges of the line above (character places are estimates). */
const UNDERLINE_WORD_EDGE = 0.5;
/** A name: what a misplaced overline is snapped to starts with a capital (`RESET`, `Halting`). */
const CAPITAL = /^\p{Lu}$/u;
/** A misplaced run is read as the word it cuts when that word's estimated width is the rule's within this share. */
const OVERLINE_SNAP_WIDTH = 0.4;
/** Covered characters of one overline sit on one baseline, give or take a script shift (em). */
const OVERLINE_BASELINE = 0.5;
/** A gap this wide (em) inside a numerator or denominator splits table cells, not the parts of a formula. */
const RULE_CELL_GAP = 1;
/** Another row this close (em) to the numerator-denominator distance under the denominator makes a table. */
const RULE_ROW_LEADING = 0.2;
/** A part this close (em) to both ends of a bar fills it, as a numerator or denominator does. */
const RULE_FILL = 0.25;
/** Text this much (em) nearer a bar than the nearest part of one side is not on that part's line (a script is). */
const RULE_CROWD = 0.4;
/** Two words in one text item: a line of prose. */
const PROSE = /\p{L}{2,}\s+\p{L}{2,}/u;
/** A fraction nested over a bar has its denominator at most this far (em) above it. */
const RULE_NESTED_MAX = 1;
/** An item that is just a radical sign. */
const RADICAL = /^\s*\u221A\s*$/u;
/** Rules whose ends are this close (em) are as long as each other. */
const RULE_SAME_EDGE = 0.1;

interface CharBox {
  item: number;
  index: number;
  x0: number;
  x1: number;
}

/**
 * Thin horizontal rules in the page's operator list are what TeX and Word draw for `\overline` and fraction
 * bars; no text item carries them. Narrowest rule first: a rule with a numerator-like group above it and a
 * denominator-like group below, both centred on it, is a fraction (`num/den` at the height of what stands
 * beside it); a rule right above a run of characters covering most of it is an overline, written
 * `\overline{…}`. Anything else (underlines, table borders, header rules) is ignored.
 */
function applyRules(items: PdfTextItem[], rules: PdfRule[]): { items: PdfTextItem[]; stacked: number } {
  if (rules.length === 0 || items.length === 0) return { items, stacked: 0 };
  const bucket = (y: number) => Math.floor(y / 4);
  const byHeight = new Map<number, number[]>();
  items.forEach((it, i) => {
    if (it.rtl || it.str.trim() === '') return;
    const k = bucket(it.y);
    const list = byHeight.get(k);
    if (list) list.push(i);
    else byHeight.set(k, [i]);
  });
  const pc = (i: number): number => {
    const it = items[i] as PdfTextItem;
    return it.width / Math.max(Array.from(it.str).length, 1);
  };
  const visible = (i: number): { x0: number; x1: number } => {
    const it = items[i] as PdfTextItem;
    const chars = Array.from(it.str);
    const first = chars.findIndex((c) => c.trim() !== '');
    let last = chars.length - 1;
    while (last > first && (chars[last] as string).trim() === '') last--;
    return { x0: it.x + first * pc(i), x1: it.x + (last + 1) * pc(i) };
  };
  const near = (y0: number, y1: number): number[] => {
    const found: number[] = [];
    for (let k = bucket(y0); k <= bucket(y1); k++) {
      for (const i of byHeight.get(k) ?? []) {
        const y = (items[i] as PdfTextItem).y;
        if (y >= y0 && y <= y1) found.push(i);
      }
    }
    return found;
  };
  const out = items.slice();
  // Items split by an overline, keyed by index: the pieces go back in place (buildLines is content-ordered).
  const split = new Map<number, PdfTextItem[]>();
  const used = new Set<number>();
  // Indices rewritten by an overline, with that overline: not available to another overline, but still to a
  // fraction bar the overline lies within (whose part then keeps the overline); to any other rule they are used.
  const overlined = new Map<number, PdfRule>();
  // Indices consumed by a fraction (not by an overline): a bar over one of these is the next fraction out.
  const stackedParts = new Set<number>();
  let stacked = 0;
  const queue = rules.slice().sort((a, b) => a.x1 - a.x0 - (b.x1 - b.x0));
  // Bars put back once behind the overline of their denominator (as long as the bar, so sorted either way).
  const deferred = new Set<PdfRule>();
  while (queue.length > 0) {
    const rule = queue.shift() as PdfRule;
    // Not taken for this rule: used, or overlined by a rule that does not lie within this one (the overline of
    // a neighbouring formula, or of a table cell in another row).
    const taken = (i: number): boolean => {
      if (used.has(i)) return true;
      const o = overlined.get(i);
      if (o === undefined) return false;
      const tol = RULE_FIT * (items[i] as PdfTextItem).fontSize;
      return o.x0 < rule.x0 - tol || o.x1 > rule.x1 + tol;
    };
    const w = rule.x1 - rule.x0;
    const ry = (rule.y0 + rule.y1) / 2;
    // The local em: the biggest text near the rule that stands over or under it.
    let em = 0;
    for (const i of near(ry - 25, ry + 25)) {
      const v = visible(i);
      if (taken(i) || v.x1 <= rule.x0 || v.x0 >= rule.x1) continue;
      em = Math.max(em, (items[i] as PdfTextItem).fontSize);
    }
    if (em === 0) continue;
    const reach = em * (RULE_ABOVE_MAX + 0.5);
    const around = near(ry - em * (RULE_BELOW_MAX + 0.5), ry + reach).filter((i) => !taken(i));
    const lo = rule.x0 - RULE_FIT * em;
    const hi = rule.x1 + RULE_FIT * em;
    const touches = (i: number): boolean => {
      const v = visible(i);
      return v.x1 > rule.x0 && v.x0 < rule.x1;
    };
    // ---- fraction
    // An item over a bar at least as long as this rule, set right on it (no text between), is that bar's
    // numerator: this rule is the overline of the denominator under it (`\frac{\overline{z}}{\overline{w}}`).
    // A nested fraction's bar has its own numerator between it and the bar over it.
    const numeratorLine = (r: PdfRule, i: number): boolean => {
      const ry2 = (r.y0 + r.y1) / 2;
      const y = (items[i] as PdfTextItem).y;
      return near(ry2 + RULE_ABOVE_MIN * em, ry2 + RULE_ABOVE_MAX * em).some((j) => {
        const v = visible(j);
        return (
          j !== i &&
          !taken(j) &&
          Math.abs((items[j] as PdfTextItem).y - y) <= OVERLINE_BASELINE * em &&
          v.x1 > r.x0 &&
          v.x0 < r.x1
        );
      });
    };
    const barBetween = (i: number): boolean => {
      const v = visible(i);
      const y = (items[i] as PdfTextItem).y;
      return rules.some((r) => {
        const ry2 = (r.y0 + r.y1) / 2;
        return (
          r !== rule &&
          ry2 > ry &&
          ry2 < y &&
          // That bar can take the item as its numerator (see overlinedOver), or as a script on its numerator's line;
          // one too close to it on its own stays this rule's.
          (y - ry2 > RULE_ABOVE_MIN * em || overlined.has(i) || numeratorLine(r, i)) &&
          r.x0 <= rule.x0 + RULE_SAME_EDGE * em &&
          r.x1 >= rule.x1 - RULE_SAME_EDGE * em &&
          v.x1 > r.x0 &&
          v.x0 < r.x1 &&
          !near(ry, ry2).some((j) => touches(j))
        );
      });
    };
    // A numerator under an overline sits closer to the bar than a plain one: TeX keeps the numerator's depth, not
    // its baseline, clear of the bar (`\frac{\overline{BD}}{\overline{DC}}` inline). The overline lies within
    // this bar (or the item would be taken).
    const overlinedOver = (i: number): boolean => {
      const o = overlined.get(i);
      return o !== undefined && (o.y0 + o.y1) / 2 > ry;
    };
    // So does the rest of that numerator's line: the sign between two overlined letters (`\overline{x} - \overline{y}`).
    const besideOverlinedOver = (i: number): boolean => {
      const y = (items[i] as PdfTextItem).y;
      return (
        touches(i) &&
        around.some(
          (j) => j !== i && overlinedOver(j) && Math.abs((items[j] as PdfTextItem).y - y) <= 0.05 * em,
        )
      );
    };
    const above = around.filter((i) => {
      const d = (items[i] as PdfTextItem).y - ry;
      return (
        (d > RULE_ABOVE_MIN * em || (d > 0 && (overlinedOver(i) || besideOverlinedOver(i)))) &&
        d <= RULE_ABOVE_MAX * em &&
        (touches(i) || (visible(i).x1 > lo && visible(i).x0 < hi)) &&
        !barBetween(i)
      );
    });
    const below = around.filter((i) => {
      const d = ry - (items[i] as PdfTextItem).y;
      return (
        d > RULE_BELOW_MIN * em &&
        d <= RULE_BELOW_MAX * em &&
        (touches(i) || (visible(i).x1 > lo && visible(i).x0 < hi))
      );
    });
    const span = (list: number[]) => ({
      x0: Math.min(...list.map((i) => visible(i).x0)),
      x1: Math.max(...list.map((i) => visible(i).x1)),
    });
    let done = false;
    if (above.length > 0 && below.length > 0) {
      const a = span(above);
      const b = span(below);
      const fits = (s: { x0: number; x1: number }) =>
        s.x0 >= lo && s.x1 <= hi && Math.abs((s.x0 + s.x1) / 2 - (rule.x0 + rule.x1) / 2) <= RULE_CENTRE * em;
      // A formula fills its bar: the wider of numerator and denominator spans it end to end, gaps and all (an
      // inference rule spaces its premises a quad apart). A table rule runs past its cells by the column padding.
      const filled = [a, b].some((s) => s.x0 - rule.x0 <= RULE_FILL * em && rule.x1 - s.x1 <= RULE_FILL * em);
      // Table cells, not a formula: a wide gap inside either side, or another row under the "denominator" at the
      // same distance.
      const cellGap = (list: number[]): boolean => {
        const ordered = list.slice().sort((p, q) => visible(p).x0 - visible(q).x0);
        let end = Number.NEGATIVE_INFINITY;
        for (const i of ordered) {
          const v = visible(i);
          if (end > Number.NEGATIVE_INFINITY && v.x0 - end >= RULE_CELL_GAP * em) return true;
          end = Math.max(end, v.x1);
        }
        return false;
      };
      // A row is cells inside the rule's columns: a paragraph line that runs on past the rule (the next line after
      // a display set with the short skips sits about this far under the fraction) is not one, even where only an
      // inline formula of it lies inside them. The line is its items with no cell gap between them.
      const tableRow = (): boolean => {
        const topY = Math.min(...above.map((i) => (items[i] as PdfTextItem).y));
        const bottomY = Math.min(...below.map((i) => (items[i] as PdfTextItem).y));
        const step = topY - bottomY;
        const nextY = bottomY - step;
        const row = near(nextY - RULE_ROW_LEADING * em, nextY + RULE_ROW_LEADING * em)
          .filter((j) => !taken(j))
          .sort((p, q) => visible(p).x0 - visible(q).x0);
        // The run of row items around j with no cell gap between them, grown until it stops changing (a run
        // reaches left one item at a time: `= x + 1` under a fraction set in an align).
        const runOf = (j: number): { x0: number; x1: number } => {
          let { x0, x1 } = visible(j);
          for (let grown = true; grown; ) {
            grown = false;
            for (const k of row) {
              const v = visible(k);
              if (
                v.x0 <= x1 + RULE_CELL_GAP * em &&
                v.x1 >= x0 - RULE_CELL_GAP * em &&
                (v.x0 < x0 || v.x1 > x1)
              ) {
                x0 = Math.min(x0, v.x0);
                x1 = Math.max(x1, v.x1);
                grown = true;
              }
            }
          }
          return { x0, x1 };
        };
        // Under a bar its parts fill, a row is a table's only when it lines up with both parts on one edge of a
        // column (`@{}l@{}` has no padding to tell the rule from a fraction bar); a formula centres them.
        const edge = RULE_SAME_EDGE * em;
        const column = (c: { x0: number; x1: number }): boolean => {
          const left = Math.abs(a.x0 - b.x0) <= edge && Math.abs(c.x0 - b.x0) <= edge;
          const right = Math.abs(a.x1 - b.x1) <= edge && Math.abs(c.x1 - b.x1) <= edge;
          const mid = (s: { x0: number; x1: number }) => (s.x0 + s.x1) / 2;
          const centred = Math.abs(mid(a) - mid(b)) <= edge && Math.abs(mid(c) - mid(b)) <= edge;
          // Parts and row as wide as each other line up on both edges and on the centre: a column of cells.
          return (left && right) || ((left || right) && !centred);
        };
        return row.some((j) => {
          const v = visible(j);
          if (v.x0 < lo || v.x1 > hi) return false;
          const run = runOf(j);
          if (run.x0 < lo || run.x1 > hi || (filled && !column(run))) return false;
          const jy = (items[j] as PdfTextItem).y;
          // Another bar between that row and the denominator, or right under that row, makes it part of a
          // nested or a next fraction.
          return !rules.some(
            (r) =>
              r !== rule &&
              (r.y0 + r.y1) / 2 < bottomY &&
              (r.y0 + r.y1) / 2 >= jy - RULE_ABOVE_MAX * em &&
              v.x1 > r.x0 &&
              v.x0 < r.x1,
          );
        });
      };
      // With an overlined part, other text set between the bar and either part (a script-size numerator right on
      // the bar, under the cell of the row above) means the parts are not this bar's own.
      const crowded = (): boolean => {
        if (![...above, ...below].some((i) => overlined.has(i))) return false;
        const nearest = (list: number[]) =>
          Math.min(...list.map((i) => Math.abs((items[i] as PdfTextItem).y - ry)));
        const up = nearest(above);
        const down = nearest(below);
        return near(ry - down, ry + up).some((j) => {
          // A radical sign hangs from its vinculum, below the baseline of what it covers.
          if (
            taken(j) ||
            above.includes(j) ||
            below.includes(j) ||
            !touches(j) ||
            RADICAL.test(items[j]?.str ?? '')
          )
            return false;
          const d = (items[j] as PdfTextItem).y - ry;
          return (d > 0 && d < up - RULE_CROWD * em) || (d < 0 && -d < down - RULE_CROWD * em);
        });
      };
      // Under a numerator whose overline is about as long as the rule, a plain denominator the rule covers the way
      // an overline covers its text may be that overline: a column of overlined names (`\overline{RESET}` over
      // `\overline{CLEAR}`) reads as one. A denominator with an overline of its own between it and the rule is not.
      const overlineOfBelow = (): boolean => {
        const long = (o: PdfRule | undefined) => o !== undefined && o.x1 - o.x0 >= OVERLINE_COVER * w;
        if (!above.some((i) => long(overlined.get(i))) || below.some((i) => overlined.has(i))) return false;
        const lowest = Math.max(...below.map((i) => ry - (items[i] as PdfTextItem).y));
        const own = rules.some((r) => {
          const ry2 = (r.y0 + r.y1) / 2;
          return (
            r !== rule &&
            ry2 < ry &&
            ry2 > ry - lowest &&
            Math.abs(r.x0 - rule.x0) <= RULE_SAME_EDGE * em &&
            Math.abs(r.x1 - rule.x1) <= RULE_SAME_EDGE * em
          );
        });
        return (
          !own &&
          lowest >= OVERLINE_BELOW_MIN * em &&
          lowest <= OVERLINE_BELOW_MAX * em &&
          b.x1 - b.x0 >= OVERLINE_COVER * w &&
          b.x0 - rule.x0 <= OVERLINE_OVERHANG * em &&
          rule.x1 - b.x1 <= OVERLINE_OVERHANG * em
        );
      };
      // With an overlined part, a part that runs words together like a sentence is a line of text, and the rule
      // under the line above it an underline (`\uline{...}` over `with $\overline{\lim}$`).
      const prose = (): boolean =>
        [...above, ...below].some((i) => overlined.has(i)) &&
        [...above, ...below].some((i) => {
          const it = items[i] as PdfTextItem;
          return !it.mathItalic && PROSE.test(it.str);
        });
      const shape =
        fits(a) &&
        fits(b) &&
        w <= Math.max(a.x1 - a.x0, b.x1 - b.x0) + RULE_SLACK * em &&
        !crowded() &&
        !overlineOfBelow() &&
        !prose();
      const table = shape && ((!filled && (cellGap(above) || cellGap(below))) || tableRow());
      // A header rule over table rows is neither a fraction bar nor an overline of the row under it.
      if (table) continue;
      if (shape) {
        // The overline of a denominator wider than the numerator is a rule as long as this bar, between the bar and
        // the denominator: read it first, so the denominator keeps it (`\frac{\overline{z}}{\overline{w}}`).
        const own = deferred.has(rule)
          ? []
          : queue.filter(
              (r) =>
                Math.abs(r.x0 - rule.x0) <= RULE_SAME_EDGE * em &&
                Math.abs(r.x1 - rule.x1) <= RULE_SAME_EDGE * em &&
                (r.y0 + r.y1) / 2 < ry &&
                below.some((i) => {
                  const d = (r.y0 + r.y1) / 2 - (items[i] as PdfTextItem).y;
                  return d >= OVERLINE_BELOW_MIN * em && d <= OVERLINE_BELOW_MAX * em && touches(i);
                }),
            );
        if (own.length > 0) {
          deferred.add(rule);
          queue.splice(queue.indexOf(own[own.length - 1] as PdfRule) + 1, 0, rule);
          continue;
        }
        const join = (list: number[]): string => {
          const ordered = list
            .slice()
            .sort((p, q) => (items[p] as PdfTextItem).x - (items[q] as PdfTextItem).x);
          let str = '';
          let prevEnd: number | undefined;
          for (const i of ordered) {
            const v = visible(i);
            if (prevEnd !== undefined && v.x0 - prevEnd >= RULE_PART_GAP * em) str += ' ';
            // An item an earlier (narrower) bar overlined keeps its overline inside the fraction.
            const pieces = split.get(i);
            str += (pieces ? pieces.map((p) => p.str).join('') : (items[i] as PdfTextItem).str).trim();
            prevEnd = v.x1;
          }
          return str;
        };
        // A line under the denominator's line that sits on a bar of its own is that bar's numerator (the next row of
        // a formula sheet): it stays out of this denominator.
        const denominatorTop = Math.max(...below.map((i) => (items[i] as PdfTextItem).y));
        const onBarBelow = (i: number): boolean => {
          const y = (items[i] as PdfTextItem).y;
          const v = visible(i);
          return rules.some((r) => {
            const ry2 = (r.y0 + r.y1) / 2;
            return (
              r !== rule &&
              ry2 < y &&
              y - ry2 <= RULE_ABOVE_MAX * em &&
              y - ry2 < ry - y &&
              v.x1 > r.x0 &&
              v.x0 < r.x1
            );
          });
        };
        const denominator = below.filter(
          (i) => !(denominatorTop - (items[i] as PdfTextItem).y > OVERLINE_BASELINE * em && onBarBelow(i)),
        );
        // What is left must still be centred under the bar, or the rows are not told apart: leave the bar alone.
        if (denominator.length < below.length && !fits(span(denominator))) continue;
        const top = items[above[0] as number] as PdfTextItem;
        const beside = around.find((i) => {
          if (above.includes(i) || below.includes(i)) return false;
          const v = visible(i);
          return (
            Math.abs((items[i] as PdfTextItem).y - ry) <= 0.35 * em &&
            (v.x1 <= rule.x0 + 0.1 * em || v.x0 >= rule.x1 - 0.1 * em)
          );
        });
        const y = beside === undefined ? ry - 0.25 * em : (items[beside] as PdfTextItem).y;
        out[above[0] as number] = {
          ...top,
          str: `${fractionPart(join(above))}/${fractionPart(join(denominator))}`,
          x: rule.x0,
          y,
          width: w,
          fontSize: em,
          eol: false,
        };
        for (const i of [...above.slice(1), ...denominator])
          out[i] = { ...(items[i] as PdfTextItem), str: '' };
        for (const i of [...above, ...denominator]) {
          used.add(i);
          stackedParts.add(i);
          split.delete(i);
        }
        stacked++;
        done = true;
      }
    }
    if (done) continue;
    // ---- overline
    // A stacked fraction sitting in the numerator band means this bar belongs to a fraction nested over the text
    // below it, not to an overline. Nested fractions are not composed; the text is left as it reads.
    // Its denominator sits right on this bar (a fraction on the line above is further off).
    const overStacked = near(ry, ry + reach).some((i) => {
      if (!stackedParts.has(i)) return false;
      const d = (items[i] as PdfTextItem).y - ry;
      return d > RULE_ABOVE_MIN * em && d <= RULE_NESTED_MAX * em && touches(i);
    });
    if (overStacked) continue;
    // Text over another bar as long as this rule, set right above it (a numerator over the fraction bar on the
    // overline of its denominator: `\frac{\overline{BC}}{\overline{EF}}`), stands on that bar, not on this rule.
    const onBar = (i: number): boolean => {
      const y = (items[i] as PdfTextItem).y;
      const v = visible(i);
      return rules.some((r) => {
        const ry2 = (r.y0 + r.y1) / 2;
        return (
          r !== rule &&
          ry2 > ry &&
          ry2 < y &&
          Math.abs(r.x0 - rule.x0) <= RULE_SAME_EDGE * em &&
          Math.abs(r.x1 - rule.x1) <= RULE_SAME_EDGE * em &&
          r.x0 < v.x1 &&
          r.x1 > v.x0
        );
      });
    };
    const textAbove = (reachEm: number): boolean =>
      near(ry - 0.05 * em, ry + reachEm * em).some(
        (i) => !used.has(i) && !overlined.has(i) && touches(i) && !onBar(i),
      );
    if (textAbove(UNDERLINE_REACH)) continue;
    // A run is plain text when it has letters and nothing of a formula: no glyph in a math face and no math
    // symbol. `\mathrm{span}(v)` and `\operatorname{conv}(S)` set their names in the text face, so one math
    // glyph is enough; a run of digits and brackets (`\overline{142857}`) has no word to underline.
    const isPlainText = (run: CharBox[]): boolean => {
      const char = (bx: CharBox) => Array.from((items[bx.item] as PdfTextItem).str)[bx.index] ?? '';
      const math = (bx: CharBox) => {
        const it = items[bx.item] as PdfTextItem;
        return Boolean(it.mathItalic || it.symbol) || IS_MATH_SYMBOL.test(char(bx));
      };
      return run.some((bx) => LETTER.test(char(bx))) && !run.some(math);
    };
    const boxes: CharBox[] = [];
    for (const i of around) {
      const it = items[i] as PdfTextItem;
      const d = ry - it.y;
      if (overlined.has(i) || d < OVERLINE_BELOW_MIN * em || d > OVERLINE_BELOW_MAX * em) continue;
      const step = pc(i);
      Array.from(it.str).forEach((c, index) => {
        if (c.trim() === '') return;
        const x0 = it.x + index * step;
        const mid = x0 + step / 2;
        if (mid >= rule.x0 && mid <= rule.x1) boxes.push({ item: i, index, x0, x1: x0 + step });
      });
    }
    if (boxes.length === 0) continue;
    const ys = boxes.map((bx) => (items[bx.item] as PdfTextItem).y);
    if (Math.max(...ys) - Math.min(...ys) > OVERLINE_BASELINE * em) continue;
    // Under a line set this close above, a long plain-text run is overlined only when the rule sits further from
    // that line than an underline under descenders does, does not span words of that line (an underline runs from
    // the start of one word to the end of another), and covers whole words of its own: character places inside an
    // item are estimates, and a run that cuts a word is a misplaced one (`\overline{\mathsf{ENABLE}}` is kept).
    // A line of text above keeps counting after another bar overlined a word of it.
    const above45 = near(ry - 0.05 * em, ry + UNDERLINE_DESCENDER_REACH * em).filter(
      (i) => !used.has(i) && (!overlined.has(i) || PROSE.test((items[i] as PdfTextItem).str)) && touches(i),
    );
    const wordsAbove = (): boolean => {
      const starts: number[] = [];
      const ends: number[] = [];
      for (const i of above45) {
        const it = items[i] as PdfTextItem;
        const chars = Array.from(it.str);
        chars.forEach((c, k) => {
          if (c.trim() === '') return;
          if (k === 0 || (chars[k - 1] as string).trim() === '') starts.push(it.x + k * pc(i));
          if (k === chars.length - 1 || (chars[k + 1] as string).trim() === '')
            ends.push(it.x + (k + 1) * pc(i));
        });
      }
      const tol = UNDERLINE_WORD_EDGE * em;
      return (
        starts.some((x) => Math.abs(x - rule.x0) <= tol) && ends.some((x) => Math.abs(x - rule.x1) <= tol)
      );
    };
    const wholeWords = (): boolean => {
      const sorted = boxes.slice().sort((p, q) => p.x0 - q.x0);
      const edge = (bx: CharBox, step: number): boolean => {
        const c = Array.from((items[bx.item] as PdfTextItem).str)[bx.index + step];
        return c === undefined || c.trim() === '' || !LETTER.test(c);
      };
      return edge(sorted[0] as CharBox, -1) && edge(sorted[sorted.length - 1] as CharBox, 1);
    };
    // Two words of one item under the rule are a line of prose, even with an inline formula's glyph in the run
    // (`small text under it with $\overline{z}$` under an underlined title).
    const proseRun = (): boolean =>
      [...new Set(boxes.map((bx) => bx.item))].some((i) => {
        const idx = boxes.filter((bx) => bx.item === i).map((bx) => bx.index);
        const covered = Array.from((items[i] as PdfTextItem).str).slice(
          Math.min(...idx),
          Math.max(...idx) + 1,
        );
        return PROSE.test(covered.join(''));
      });
    // A run that cuts words inside one item under a bar as long as one word of it is that word, misplaced: the
    // item's characters are given equal widths, so a capitalised name after lower-case text is placed too far
    // left (`as i\overline{n RESET}` is `as in \overline{RESET}`). All but one of the word's characters are in the run,
    // no other word has as many, and the word's estimated width is the bar's, give or take `OVERLINE_SNAP_WIDTH`.
    const misplacedWord = (): CharBox[] | undefined => {
      const i = (boxes[0] as CharBox).item;
      if (boxes.some((bx) => bx.item !== i)) return undefined;
      const it = items[i] as PdfTextItem;
      const chars = Array.from(it.str);
      const words: [number, number][] = [];
      chars.forEach((c, k) => {
        if (!wordEdge.test(c)) return;
        const lastWord = words[words.length - 1];
        if (lastWord !== undefined && lastWord[1] === k - 1) lastWord[1] = k;
        else words.push([k, k]);
      });
      const count = ([a, b]: [number, number]) => boxes.filter((bx) => bx.index >= a && bx.index <= b).length;
      const ranked = words.map((wd) => ({ wd, n: count(wd) })).sort((p, q) => q.n - p.n);
      const best = ranked[0];
      if (best === undefined || (ranked[1] !== undefined && ranked[1].n === best.n)) return undefined;
      const [a, b] = best.wd;
      const len = b - a + 1;
      const step = pc(i);
      if (len < 2 || !CAPITAL.test(chars[a] as string) || best.n < len - 1) return undefined;
      if (Math.abs((len * step) / w - 1) > OVERLINE_SNAP_WIDTH) return undefined;
      return chars
        .slice(a, b + 1)
        .map((_, k) => ({ item: i, index: a + k, x0: it.x + (a + k) * step, x1: it.x + (a + k + 1) * step }));
    };
    let snapped = false;
    if (above45.length > 0 && boxes.length > OVERLINE_SHORT_RUN && (isPlainText(boxes) || proseRun())) {
      const gap = Math.min(...above45.map((i) => (items[i] as PdfTextItem).y - ry));
      if (gap <= UNDERLINE_DESCENDER_SURE * em || wordsAbove()) continue;
      if (!wholeWords()) {
        const word = misplacedWord();
        if (word === undefined) continue;
        boxes.splice(0, boxes.length, ...word);
        snapped = true;
      }
    }
    boxes.sort((p, q) => p.x0 - q.x0);
    const first = boxes[0] as CharBox;
    const last = boxes[boxes.length - 1] as CharBox;
    let covered = 0;
    let edge = rule.x0;
    for (const bx of boxes) {
      const s = Math.max(bx.x0, edge, rule.x0);
      const e = Math.min(bx.x1, rule.x1);
      if (e > s) covered += e - s;
      edge = Math.max(edge, e);
    }
    if (!snapped && covered < OVERLINE_COVER * w) continue;
    if (
      !snapped &&
      (first.x0 - rule.x0 > OVERLINE_OVERHANG * em || rule.x1 - last.x1 > OVERLINE_OVERHANG * em)
    )
      continue;
    if (w > OVERLINE_MAX_EM * em) continue;
    // Rewrite the covered characters of each item: split it, the covered run becomes \overline{…}.
    const perItem = new Map<number, number[]>();
    for (const bx of boxes) perItem.set(bx.item, [...(perItem.get(bx.item) ?? []), bx.index]);
    const order = [...perItem.keys()].sort(
      (p, q) => (items[p] as PdfTextItem).x - (items[q] as PdfTextItem).x,
    );
    order.forEach((i, n) => {
      const it = items[i] as PdfTextItem;
      const chars = Array.from(it.str);
      const idx = perItem.get(i) as number[];
      const lo2 = Math.min(...idx);
      const hi2 = Math.max(...idx);
      const step = pc(i);
      const piece = (from: number, to: number, str: string, eol: boolean): PdfTextItem => ({
        ...it,
        str,
        x: it.x + from * step,
        width: (to - from) * step,
        eol,
      });
      const body = chars.slice(lo2, hi2 + 1).join('');
      const mid = `${n === 0 ? '\\overline{' : ''}${body}${n === order.length - 1 ? '}' : ''}`;
      const pieces: PdfTextItem[] = [];
      if (lo2 > 0) pieces.push(piece(0, lo2, chars.slice(0, lo2).join(''), false));
      pieces.push(piece(lo2, hi2 + 1, mid, hi2 + 1 >= chars.length ? it.eol : false));
      if (hi2 + 1 < chars.length)
        pieces.push(piece(hi2 + 1, chars.length, chars.slice(hi2 + 1).join(''), it.eol));
      out[i] = pieces[0] as PdfTextItem;
      split.set(i, pieces);
      overlined.set(i, rule);
    });
  }
  return { items: split.size > 0 ? out.flatMap((it, i) => split.get(i) ?? [it]) : out, stacked };
}

// ---- v2: full-size stacked fractions -------------------------------------------------------------------------

const WHITESPACE = /\s/u;
const OPENING_DELIMITER = /[([{|\u27E8\u2308\u230A]$/u;
/** An operator at either end of an item's string (pdf.js may pad it with a space). */
const FRACTION_EDGE =
  /^\s*[=+\u2212\u00B7\u22C5\u00D7\u2217<>\u2264\u2265\u2248\u223C\u2260\u2208]|[=+\u2212\u00B7\u22C5\u00D7\u2217<>\u2264\u2265\u2248\u223C\u2260\u2208]\s*$/u;
/** What may stand next to a fraction: an item that is just an arithmetic or relation sign (not a hyphen). */
const FRACTION_OPERATOR = /^[=+\u2212\u00B7\u22C5\u00D7\u2217<>\u2264\u2265\u2248\u223C\u2260\u2208]$/u;

/**
 * Word, OMML and TeX displays set a fraction as two full-size items, numerator over denominator, centred on
 * an operator's baseline. Nothing marks them as a fraction (they are not script size), and their distance equals
 * a line gap, so they came out as separate lines. Rewrite such a pair, when an operator stands beside it at its
 * middle height, as one item "a/b" on that baseline. Best effort: without an operator beside it (a table cell
 * above another) nothing is rewritten. Items are bucketed by height, so the search stays close to linear.
 */
function stackFractions(items: PdfTextItem[]): { items: PdfTextItem[]; stacked: number } {
  // Nothing to do without an operator item (checked on the raw strings, cheaply).
  if (!items.some((it) => FRACTION_EDGE.test(it.str))) return { items, stacked: 0 };
  const text = items.map((it) => it.str.trim());
  const candidates = items.map((it, i) => {
    const t = text[i] as string;
    if (it.rtl || t.length < 1 || t.length > 8 || WHITESPACE.test(t)) return false;
    // Equal-width code-like runs are not fractions.
    return !(it.mono && it.width / (Math.max(codePoints(it.str).length, 1) * it.fontSize) >= 0.52);
  });
  const candidate = (i: number): boolean => candidates[i] as boolean;
  // pdf.js appends the space it saw after an item to its string and width: measure the visible text only.
  const widthOf = (i: number): number => {
    const it = items[i] as PdfTextItem;
    return it.str.length === 0 ? 0 : (it.width * (text[i] as string).length) / it.str.length;
  };
  const bucket = (y: number) => Math.floor(y / 2);
  const byHeight = new Map<number, number[]>();
  items.forEach((it, i) => {
    const k = bucket(it.y);
    const list = byHeight.get(k);
    if (list) list.push(i);
    else byHeight.set(k, [i]);
  });
  const itemsAt = (y: number, reach: number): number[] => {
    const found: number[] = [];
    for (let k = bucket(y - reach); k <= bucket(y + reach); k++) {
      for (const i of byHeight.get(k) ?? [])
        if (Math.abs((items[i] as PdfTextItem).y - y) <= reach) found.push(i);
    }
    return found;
  };
  // Another numerator-over-denominator column next to this one with no operator between them is a matrix.
  const hasSiblingColumn = (a: number, b: number, x0: number, x1: number, mid: number): boolean => {
    const top = items[a] as PdfTextItem;
    const bottom = items[b] as PdfTextItem;
    const reach = 1.5 * top.fontSize;
    const beside = (y: number): number[] =>
      itemsAt(y, 0.35 * top.fontSize).filter((j) => {
        if (j === a || j === b || !candidate(j)) return false;
        const it = items[j] as PdfTextItem;
        const rightGap = it.x - x1;
        const leftGap = x0 - (it.x + widthOf(j));
        return (
          (rightGap >= -0.1 * top.fontSize && rightGap <= reach) ||
          (leftGap >= -0.1 * top.fontSize && leftGap <= reach)
        );
      });
    for (const t of beside(top.y)) {
      const tt = items[t] as PdfTextItem;
      const tx1 = tt.x + widthOf(t);
      const twin = beside(bottom.y).some((u) => {
        const ut = items[u] as PdfTextItem;
        return Math.min(tx1, ut.x + widthOf(u)) - Math.max(tt.x, ut.x) > 0;
      });
      if (!twin) continue;
      const [lo, hi] = tt.x >= x1 - 0.1 * top.fontSize ? [x1, tt.x] : [tx1, x0];
      const operatorBetween = itemsAt(mid, 0.35 * top.fontSize).some((i) => {
        const it = items[i] as PdfTextItem;
        return (
          FRACTION_OPERATOR.test(text[i] as string) &&
          it.x >= lo - 0.1 * top.fontSize &&
          it.x <= hi + 0.1 * top.fontSize
        );
      });
      if (!operatorBetween) return true;
    }
    return false;
  };
  const out = items.slice();
  const used = new Set<number>();
  let stacked = 0;
  // Start from the operators (there are few): the pair must sit beside one, centred on its height.
  for (let m = 0; m < items.length; m++) {
    const anchor = items[m] as PdfTextItem;
    if (!FRACTION_OPERATOR.test(text[m] as string)) continue;
    const fs = anchor.fontSize;
    const mLeft = anchor.x;
    const mRight = anchor.x + widthOf(m);
    // Candidates above and below the operator.
    const beside = (lo: number, hi: number): number[] => {
      const found: number[] = [];
      for (let k = bucket(lo); k <= bucket(hi); k++) {
        for (const i of byHeight.get(k) ?? []) {
          if (i === m || used.has(i) || !candidate(i)) continue;
          const it = items[i] as PdfTextItem;
          if (it.x <= mRight + fs + 1 && it.x + widthOf(i) >= mLeft - fs - 1) found.push(i);
        }
      }
      return found;
    };
    const tops = beside(anchor.y + 0.25 * fs, anchor.y + 1.3 * fs);
    const bottoms = beside(anchor.y - 1.3 * fs, anchor.y - 0.25 * fs);
    search: for (const a of tops) {
      const top = items[a] as PdfTextItem;
      if (top.fontSize < 0.8 * fs) continue;
      const topW = widthOf(a);
      // Cheap horizontal gate: within a em of the operator on either side.
      if (top.x > mRight + fs + 1 || top.x + topW < mLeft - fs - 1) continue;
      for (const b of bottoms) {
        if (used.has(b)) continue;
        const bottom = items[b] as PdfTextItem;
        const bottomW = widthOf(b);
        const dy = top.y - bottom.y;
        if (dy < 0.6 * top.fontSize || dy > 1.8 * top.fontSize) continue;
        if (Math.abs(top.fontSize - bottom.fontSize) > 0.15 * Math.max(top.fontSize, bottom.fontSize))
          continue;
        const overlap = Math.min(top.x + topW, bottom.x + bottomW) - Math.max(top.x, bottom.x);
        if (overlap <= 0 || overlap < 0.5 * Math.min(topW, bottomW)) continue;
        const mid = (top.y + bottom.y) / 2;
        if (Math.abs(anchor.y - mid) > 0.35 * top.fontSize || top.fontSize < 0.8 * fs) continue;
        const x0 = Math.min(top.x, bottom.x);
        const x1 = Math.max(top.x + topW, bottom.x + bottomW);
        const onLeft = mRight <= x0 + 0.1 * top.fontSize && x0 - mRight <= top.fontSize;
        const onRight = mLeft >= x1 - 0.1 * top.fontSize && mLeft - x1 <= top.fontSize;
        if (!onLeft && !onRight) continue;
        // Not a fraction: a vector, matrix or cases bracket (an opening delimiter between the operator and
        // the pair, or another column of the same shape next to it), or a list ending in a separator.
        if (/[,;:]$/u.test(text[a] as string) || /[,;:]$/u.test(text[b] as string)) continue;
        const [gapLo, gapHi] = onLeft
          ? [mRight - 0.1 * fs, x0 + 0.1 * fs]
          : [x1 - 0.1 * fs, mLeft + 0.1 * fs];
        if (
          itemsAt(mid, 0.6 * fs).some(
            (i) =>
              i !== a &&
              i !== b &&
              OPENING_DELIMITER.test(text[i] as string) &&
              (items[i] as PdfTextItem).x >= gapLo &&
              (items[i] as PdfTextItem).x <= gapHi,
          )
        )
          continue;
        if (hasSiblingColumn(a, b, x0, x1, mid)) continue;
        out[a] = {
          ...top,
          str: `${fractionPart(text[a] as string)}/${fractionPart(text[b] as string)}`,
          x: x0,
          y: anchor.y,
          width: x1 - x0,
          fontSize: fs,
        };
        out[b] = { ...bottom, str: '' };
        used.add(a).add(b);
        stacked++;
        continue search;
      }
    }
  }
  return { items: out, stacked };
}
