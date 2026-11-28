// The pdf-v2 extractor's document-level passes. Layout v2 (lib/pdf-layout) reads one page at a time; the passes
// here need the whole document: running headers and footers, template pictures that repeat on every page,
// scattered diagram labels and footnote markers. Pure: pages in, pages out, no pdf.js and no @/lib import.
import type { ExtractedPage, Extractor } from './store';

export const PDF_V2_EXTRACTOR = 'pdf-v2' satisfies Extractor;
/** Bump on ANY change to what pdf-v2 writes: layout v2 rules, the page reader, or the passes in this file. */
export const PDF_V2_VERSION = 1;

/** A page line with its geometry (the shape layout v2 returns with `lines: true`). */
export interface PdfLine {
  text: string;
  /** Baseline and horizontal extent in PDF user space (y grows upwards), and font size. */
  y: number;
  x0: number;
  x1: number;
  fs: number;
  /** Short lines only: the boxes the line splits into, left to right (or right to left on a Hebrew page). */
  segments?: { text: string; x0: number; x1: number }[];
}

/** One drawn image or form: `key` is the same for the same picture at the same place; `area` is in pt². */
export interface FigurePlacement {
  key: string;
  area: number;
}

export interface PdfV2PageInput {
  pageNo: number;
  width: number;
  height: number;
  /** Layout v2 text; used as it is when `lines` is missing (a rotated page or a layout fallback). */
  text: string;
  lines?: PdfLine[];
  math: boolean;
  unmapped: number;
  placements: FigurePlacement[];
}

export interface PdfV2Stats {
  /** Running header/footer lines stripped. */
  running: number;
  /** Diagram label runs collapsed. */
  diagrams: number;
  /** Footnote markers linked to their footnote. */
  footnotes: number;
  /** Distinct pictures ignored by the figure flag because they repeat across the document. */
  repeatedFigures: number;
}

// Thresholds. Each one trades a missed strip against a wrong one; a wrong strip loses content, so every
// choice errs towards keeping text. Changing any of them changes the output: bump PDF_V2_VERSION.

/** A running header/footer lies in the top or bottom 12% of the page height. */
export const MARGIN_ZONE = 0.12;
/** Never strip or ignore anything seen on fewer pages than this. */
export const RECUR_MIN_PAGES = 3;
/** A running line or template picture must recur on at least this share of the document's pages. */
export const RECUR_SHARE = 0.5;
/** A running text line is at most body size (slide titles are bigger and are content). */
export const RUNNING_MAX_FS = 1.05;
/** Baseline tolerance (pt, at least) and share of the font size when clustering a line's occurrences. */
export const RUNNING_Y_TOL_PT = 2;
export const RUNNING_Y_TOL_EM = 0.5;
/** At most this many lines are stripped per zone per page. */
export const RUNNING_MAX_PER_ZONE = 3;
/** Footnote lines sit in the bottom 30% of the page... */
export const FOOTNOTE_ZONE = 0.3;
/** ...and are set smaller than body text. */
export const FOOTNOTE_MAX_FS = 0.92;
/** A diagram label is at most this many characters (and 3 words). */
export const LABEL_MAX_CHARS = 16;
/** A diagram run has at least this many lines... */
export const LABEL_MIN_LINES = 3;
/** ...and this many labels. */
export const LABEL_MIN_COUNT = 4;
/** At least this share of the labels are numeric or at most 3 characters long. */
export const LABEL_SHORT_SHARE = 0.5;
/** Consecutive lines of a run are at most this many font sizes apart vertically. */
export const LABEL_LINE_GAP = 4;

/** The same share as lib/pdf.ts (v1): a page whose pictures cover this much of it is a figure page. */
export const FIGURE_MIN_COVERAGE = 0.02;

/** The font size most characters of the document are set in. Bucketed to 0.1 pt, so it is cheap on big documents. */
function medianFontSize(pages: readonly PdfV2PageInput[]): number {
  const chars = new Map<number, number>();
  let total = 0;
  for (const page of pages) {
    for (const l of page.lines ?? []) {
      const n = l.text.length;
      if (n === 0) continue;
      const bucket = Math.round(l.fs * 10) / 10;
      chars.set(bucket, (chars.get(bucket) ?? 0) + n);
      total += n;
    }
  }
  let seen = 0;
  for (const [fs, n] of [...chars].sort((a, b) => a[0] - b[0])) {
    seen += n;
    if (seen * 2 >= total) return fs;
  }
  return 0;
}

const recurrence = (pageCount: number): number =>
  Math.max(RECUR_MIN_PAGES, Math.ceil(RECUR_SHARE * pageCount));

/**
 * A line's identity across pages: digits become `#` and so do roman numerals, so `Page 3` and `Page 4` are the
 * same line. Case is kept, because a heading `Example` is not a footer `EXAMPLE`.
 */
function normalizeLine(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/\p{Nd}+/gu, '#')
    .split(' ')
    .map((token) => (ROMAN.test(token) ? '#' : token))
    .join(' ');
}

const ROMAN = /^[ivxlc]{1,6}$|^[IVXLC]{1,6}$/u;
const ROMAN_VALUE: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 };

/** Value of a roman numeral token, so a roman page number can be compared with the page's own number. */
function romanValue(token: string): number {
  let total = 0;
  const digits = Array.from(token.toLowerCase(), (c) => ROMAN_VALUE[c] ?? 0);
  digits.forEach((d, i) => {
    total += d < (digits[i + 1] ?? 0) ? -d : d;
  });
  return total;
}

/** The numbers a line carries, in reading order, exactly where `normalizeLine` puts a `#`: digit runs and roman numerals. */
function numberTokens(text: string): string[] {
  return text
    .normalize('NFKC')
    .split(/\s+/u)
    .flatMap((token) => (ROMAN.test(token) ? [token] : (token.match(/\p{Nd}+/gu) ?? [])));
}

const PAGE_NUMBER_LINE = /^(?:(?:page|p\.|slide|עמוד)\s*)?[-–—]?\s*#\s*[-–—]?(?:\s*(?:\/|of|מתוך)\s*#)?$/iu;

interface Occurrence {
  page: number;
  line: number;
  zone: 'head' | 'foot';
  /** Distance from the page edge. */
  offset: number;
  fs: number;
  pageNumber: boolean;
  /** The numbers (digit runs and roman numerals) of the original text, and the page's own number, to tell a running number from a heading. */
  digits: string[];
  pageNo: number;
}

const numberValue = (token: string): number => (ROMAN.test(token) ? romanValue(token) : Number(token));

/**
 * Lines that differ only by a number are the same line to the key, but not always the same content: `Example 3`
 * and `Exercise 4` headings are body text. A pure page-number line always runs. Any other cluster runs when its
 * numbers are constant, or when every varying number follows the page number and the line is set below body size
 * (`Algorithms | 5`). A body-sized line with a varying number is content and stays.
 */
function numbersAreRunning(cluster: readonly Occurrence[], bodyFs: number): boolean {
  const first = cluster[0] as Occurrence;
  if (first.pageNumber) return true;
  for (let j = 0; j < first.digits.length; j++) {
    const values = cluster.map((o) => o.digits[j]);
    if (values.every((v) => v === first.digits[j])) continue;
    if (cluster.some((o) => o.fs >= bodyFs)) return false;
    const deltas = cluster.map((o) => numberValue(o.digits[j] ?? '') - o.pageNo);
    if (deltas.some((d) => Number.isNaN(d) || d !== deltas[0])) return false;
  }
  return true;
}

/**
 * Running headers and footers: lines in the top or bottom margin whose text (digits normalised) recurs on at
 * least half of the text pages and never fewer than three. The result maps page index to the line indexes to
 * strip. Page-number lines go on every page; any other running line is kept where it first occurs, so the deck
 * or course name stays once.
 */
export function runningLines(
  pages: readonly PdfV2PageInput[],
  bodyFs: number,
  textPages: number,
): Map<number, Set<number>> {
  const groups = new Map<string, Occurrence[]>();
  pages.forEach((page, p) => {
    page.lines?.forEach((l, i) => {
      if (l.text.trim() === '') return;
      const zone =
        l.y >= (1 - MARGIN_ZONE) * page.height ? 'head' : l.y <= MARGIN_ZONE * page.height ? 'foot' : null;
      if (!zone) return;
      const norm = normalizeLine(l.text);
      const pageNumber = PAGE_NUMBER_LINE.test(norm);
      if (!pageNumber && l.fs > RUNNING_MAX_FS * bodyFs) return;
      const key = `${zone}|${norm}`;
      const list = groups.get(key) ?? [];
      list.push({
        page: p,
        line: i,
        zone,
        offset: zone === 'head' ? page.height - l.y : l.y,
        fs: l.fs,
        pageNumber,
        digits: numberTokens(l.text),
        pageNo: page.pageNo,
      });
      groups.set(key, list);
    });
  });
  const need = recurrence(textPages);
  const strip = new Map<string, Occurrence[]>();
  for (const list of groups.values()) {
    list.sort((a, b) => a.offset - b.offset);
    let cluster: Occurrence[] = [];
    const flush = () => {
      if (new Set(cluster.map((o) => o.page)).size >= need && numbersAreRunning(cluster, bodyFs)) {
        const first = Math.min(...cluster.map((o) => o.page));
        for (const o of cluster) {
          if (!o.pageNumber && o.page === first) continue;
          const k = `${o.page}|${o.zone}`;
          const at = strip.get(k) ?? [];
          at.push(o);
          strip.set(k, at);
        }
      }
      cluster = [];
    };
    for (const o of list) {
      const prev = cluster[cluster.length - 1];
      if (prev && o.offset - prev.offset > Math.max(RUNNING_Y_TOL_PT, RUNNING_Y_TOL_EM * o.fs)) flush();
      cluster.push(o);
    }
    flush();
  }
  const result = new Map<number, Set<number>>();
  for (const list of strip.values()) {
    list.sort((a, b) => a.offset - b.offset);
    for (const o of list.slice(0, RUNNING_MAX_PER_ZONE)) {
      const set = result.get(o.page) ?? new Set<number>();
      set.add(o.line);
      result.set(o.page, set);
    }
  }
  return result;
}

/**
 * Placement keys drawn on at least half of the pages (and never fewer than three): a template background or a
 * logo, not content. A figure repeated on a few pages (a progressive build) is below that and stays content.
 */
export function repeatedPlacements(pages: readonly PdfV2PageInput[]): Set<string> {
  const seen = new Map<string, Set<number>>();
  pages.forEach((page, p) => {
    for (const placement of page.placements) {
      const on = seen.get(placement.key) ?? new Set<number>();
      on.add(p);
      seen.set(placement.key, on);
    }
  });
  const need = recurrence(pages.length);
  const repeated = new Set<string>();
  for (const [key, on] of seen) if (on.size >= need) repeated.add(key);
  return repeated;
}

const NUMBER = /^\p{Nd}+(?:[.,]\p{Nd}+)?$/u;
const MAX_LABEL_SEGMENTS = 8;

const isLabel = (text: string): boolean =>
  text !== '' &&
  Array.from(text).length <= LABEL_MAX_CHARS &&
  text.split(/\s+/u).length <= 3 &&
  (NUMBER.test(text) || !/[.!?;:]$/u.test(text));

const isLabelLine = (l: PdfLine): boolean =>
  !!l.segments &&
  l.segments.length >= 1 &&
  l.segments.length <= MAX_LABEL_SEGMENTS &&
  l.segments.every((s) => isLabel(s.text));

/** Three or more lines with the same number of cells (two or more) whose columns line up are a table. */
function isTable(run: readonly PdfLine[]): boolean {
  const bySize = new Map<number, PdfLine[]>();
  for (const l of run) {
    const n = l.segments?.length ?? 0;
    if (n >= 2) bySize.set(n, [...(bySize.get(n) ?? []), l]);
  }
  for (const [n, rows] of bySize) {
    if (rows.length < 3) continue;
    const fs = rows[0]?.fs ?? 10;
    let aligned = true;
    for (let c = 0; c < n && aligned; c++) {
      const x0 = rows.map((r) => r.segments?.[c]?.x0 ?? 0);
      const x1 = rows.map((r) => r.segments?.[c]?.x1 ?? 0);
      const within = (xs: number[]) => Math.max(...xs) - Math.min(...xs) <= fs;
      aligned = within(x0) || within(x1);
    }
    if (aligned) return true;
  }
  return false;
}

function isDiagramRun(run: readonly PdfLine[]): boolean {
  if (run.length < LABEL_MIN_LINES) return false;
  const labels = run.flatMap((l) => l.segments?.map((s) => s.text) ?? []);
  if (labels.length < LABEL_MIN_COUNT) return false;
  if (!run.some((l) => (l.segments?.length ?? 0) >= 2)) return false;
  const short = labels.filter((t) => NUMBER.test(t) || Array.from(t).length <= 3).length;
  if (short < LABEL_SHORT_SHARE * labels.length) return false;
  return !isTable(run);
}

/**
 * Scattered node and axis labels (a tree, a graph, a chart's tick marks) read as short lines of unrelated words
 * and numbers. A run of them becomes one line: `[diagram labels: 8, 3, 10]`. The labels are kept, only joined.
 */
export function collapseDiagramLabels(lines: readonly PdfLine[]): { lines: PdfLine[]; collapsed: number } {
  const out: PdfLine[] = [];
  let collapsed = 0;
  let run: PdfLine[] = [];
  const flush = () => {
    if (isDiagramRun(run)) {
      const labels = run.flatMap((l) => l.segments?.map((s) => s.text) ?? []);
      const first = run[0] as PdfLine;
      out.push({
        text: `[diagram labels: ${labels.join(', ')}]`,
        y: first.y,
        x0: Math.min(...run.map((l) => l.x0)),
        x1: Math.max(...run.map((l) => l.x1)),
        fs: first.fs,
      });
      collapsed++;
    } else {
      out.push(...run);
    }
    run = [];
  };
  for (const l of lines) {
    const label = isLabelLine(l);
    const prev = run[run.length - 1];
    if (!label || (prev && Math.abs(prev.y - l.y) > LABEL_LINE_GAP * l.fs)) flush();
    if (label) run.push(l);
    else out.push(l);
  }
  flush();
  return { lines: out, collapsed };
}

const MARK = '\\p{Nd}{1,2}|[*\u2020\u2021\u00A7]';
const FOOTNOTE_LINE = new RegExp(`^(?:\\[(${MARK})\\]|(${MARK}))\\s+\\p{L}`, 'u');
/** A function or operator name: its raised number is an exponent, never a footnote. */
const MATH_WORD = /^(?:sin|cos|tan|cot|sec|csc|log|ln|lg|exp|sinh|cosh|tanh|max|min|det|deg|dim|ker|arg)$/iu;
/** A unit of measure: `meters^2` is an area, even with no number in front of it. */
const UNIT_WORD =
  /^(?:meters?|metres?|kilometers?|kilometres?|centimeters?|centimetres?|millimeters?|millimetres?|inch|inches|feet|foot|yards?|miles?|acres?|hectares?|seconds?|minutes?|hours?|days?|grams?|kilograms?|liters?|litres?|hertz|watts?|volts?|joules?|newtons?|pascals?|kelvin|bytes?|pixels?)$/iu;
// What follows an exponent in a formula: an operator, an opening bracket or a single variable.
const MATH_AFTER = /^(?:[+\-\u2212\u00D7*/=<>\u2264\u2265(]|\p{L}(?:\s|$))/u;

// A word of at least three letters followed by a raised marker (layout v2 writes a superscript as ^2 or ^{12}).
const AFTER_WORD_MARKER = new RegExp(
  `(\\p{L}{3,})\\^(?:\\{(${MARK})\\}|(${MARK}))(?=$|[\\s.,;:!?)\\]])`,
  'gu',
);

/**
 * After-word footnote markers: `problem^2` becomes `problem[2]` when the same page has a smaller line at the
 * bottom that starts with that marker (`2 Proof in the appendix.`, which becomes `[2] Proof...`). The matching
 * footnote line is the only signal that makes this safe: `n^2` and `x^2` stay as they are. A footnote that
 * continues on the next page keeps its raised marker, which is the safe direction.
 */
export function linkFootnotes(
  lines: readonly PdfLine[],
  height: number,
  bodyFs: number,
): { lines: PdfLine[]; linked: number } {
  const notes = new Map<string, number[]>();
  let topNote = Number.NEGATIVE_INFINITY;
  lines.forEach((l, i) => {
    if (l.y > FOOTNOTE_ZONE * height || l.fs > FOOTNOTE_MAX_FS * bodyFs) return;
    const m = FOOTNOTE_LINE.exec(l.text);
    const mark = m?.[1] ?? m?.[2];
    if (mark === undefined) return;
    notes.set(mark, [...(notes.get(mark) ?? []), i]);
    topNote = Math.max(topNote, l.y);
  });
  if (notes.size === 0) return { lines: [...lines], linked: 0 };
  const out = lines.map((l) => ({ ...l }));
  const used = new Set<string>();
  let linked = 0;
  for (const l of out) {
    if (l.y <= topNote) continue;
    l.text = l.text.replace(
      AFTER_WORD_MARKER,
      (whole, base: string, braced, bare, at: number, all: string) => {
        const mark = (braced ?? bare ?? '') as string;
        if (!notes.has(mark) || MATH_WORD.test(base) || UNIT_WORD.test(base)) return whole;
        const before = all.slice(0, at);
        if (/\p{Nd}\s*$/u.test(before)) return whole; // a quantity with a unit: 12 meters^2
        if (MATH_AFTER.test(all.slice(at + whole.length).trimStart())) return whole;
        used.add(mark);
        linked++;
        return `${base}[${mark}]`;
      },
    );
  }
  for (const mark of used) {
    for (const i of notes.get(mark) ?? []) {
      const l = out[i] as PdfLine;
      if (!l.text.startsWith('[')) l.text = `[${mark}] ${l.text.slice(mark.length).trimStart()}`;
    }
  }
  return { lines: out, linked };
}

/** Pages with no lines of their own keep their layout text; this builds the text of the others. */
const joinLines = (lines: readonly PdfLine[]): string =>
  lines
    .map((l) => l.text)
    .join('\n')
    .trim();

/** Does the page draw pictures that the text does not contain? Repeated placements are template, not content. */
function hasFigure(page: PdfV2PageInput, repeated: ReadonlySet<string>): boolean {
  const pageArea = page.width * page.height;
  if (!(pageArea > 0)) return false;
  let covered = 0;
  for (const p of page.placements) if (!repeated.has(p.key)) covered += p.area;
  return covered / pageArea >= FIGURE_MIN_COVERAGE;
}

/** The document's pages with the cross-page passes applied. */
export function pdfV2Pages(pages: readonly PdfV2PageInput[]): { pages: ExtractedPage[]; stats: PdfV2Stats } {
  const stats: PdfV2Stats = { running: 0, diagrams: 0, footnotes: 0, repeatedFigures: 0 };
  const repeated = repeatedPlacements(pages);
  stats.repeatedFigures = repeated.size;
  const bodyFs = medianFontSize(pages);
  const textPages = pages.filter((p) => p.lines?.some((l) => l.text.trim() !== '')).length;
  const stripped = runningLines(pages, bodyFs, textPages);
  const out = pages.map((page, p): ExtractedPage => {
    const drop = stripped.get(p);
    let lines = page.lines;
    if (lines && drop) {
      lines = lines.filter((_, i) => !drop.has(i));
      stats.running += drop.size;
    }
    if (lines && !page.math) {
      const linked = linkFootnotes(lines, page.height, bodyFs);
      lines = linked.lines;
      stats.footnotes += linked.linked;
    }
    let diagrams = 0;
    if (lines) {
      const collapsed = collapseDiagramLabels(lines);
      lines = collapsed.lines;
      diagrams = collapsed.collapsed;
      stats.diagrams += diagrams;
    }
    const text = lines ? joinLines(lines) : page.text.trim();
    return {
      pageNo: page.pageNo,
      text,
      flags: {
        math: page.math,
        picture: hasFigure(page, repeated) || diagrams > 0,
        chart: false,
        smartArt: false,
        table: false,
      },
    };
  });
  return { pages: out, stats };
}
