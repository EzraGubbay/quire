import { group, linearizeOmml } from './omml';
import { child, children, type XNode } from './xml';

/** Stands in for an equation that has no readable text. */
export const MATH_PLACEHOLDER = '[math]';

/** Markup-compatibility namespace prefixes this reader understands; a Choice that needs anything else is skipped. */
export const KNOWN_MC: ReadonlySet<string> = new Set(['a14', 'p14', 'p15', 'a15', 'a16', 'p16']);

/** Children of the branch to use: first mc:Choice whose every Requires prefix is known, else mc:Fallback, else []. */
export function mcBranch(alt: XNode): XNode[] {
  for (const c of alt.children) {
    if (c.name !== 'mc:Choice') continue;
    const needs = (c.attrs.Requires ?? '').split(/\s+/).filter(Boolean);
    if (needs.length > 0 && needs.every((p) => KNOWN_MC.has(p))) return c.children;
  }
  return child(alt, 'mc:Fallback')?.children ?? [];
}

export function mathText(node: XNode, onMath: () => void): string {
  onMath();
  return linearizeOmml(node, { mcBranch }) || MATH_PLACEHOLDER;
}

/** Every text node of every a:t child, so CDATA sections and entity splits are not lost. */
const tText = (n: XNode): string =>
  children(n, 'a:t')
    .flatMap((t) => t.children)
    .map((c) => (c.name === '#text' ? (c.text ?? '') : ''))
    .join('');

/** A piece of paragraph text: `sh` is the baseline shift (1 superscript, -1 subscript, 0 normal). */
interface Seg {
  s: string;
  sh: -1 | 0 | 1;
  math?: true;
}

/** a:rPr@baseline is a number of thousandths of a percent or, in strict OOXML, a percentage such as "30%". */
function shiftOf(n: XNode, text: string): -1 | 0 | 1 {
  if (text.trim() === '') return 0;
  const v = Number.parseFloat(child(n, 'a:rPr')?.attrs.baseline ?? '');
  return v > 0 ? 1 : v < 0 ? -1 : 0;
}

function runs(nodes: XNode[], onMath: () => void, out: Seg[] = []): Seg[] {
  for (const n of nodes) {
    switch (n.name) {
      case 'a:r': {
        const s = tText(n);
        out.push({ s, sh: shiftOf(n, s) });
        break;
      }
      case 'a:br':
        out.push({ s: '\n', sh: 0 });
        break;
      case 'a:fld':
        if ((n.attrs.type ?? '').toLowerCase() !== 'slidenum') {
          const s = tText(n);
          out.push({ s, sh: shiftOf(n, s) });
        }
        break;
      case 'a14:m':
      case 'm:oMathPara':
      case 'm:oMath':
        out.push({ s: mathText(n, onMath), sh: 0, math: true });
        break;
      case 'mc:AlternateContent':
        runs(mcBranch(n), onMath, out);
        break;
    }
  }
  return out;
}

/** A footnote marker: a short number or list of them, a few symbols, or one lowercase letter. */
const MARKER = /^(?:\p{N}{1,3}(?:[,–-]\p{N}{1,3})*|[*†‡§¶#]{1,3}|\p{Ll})$/u;
const ORDINAL = new Set(['st', 'nd', 'rd', 'th', 'e', 'er', 're', 'ème', 'o', 'a', 'º', 'ª']);
const TRADEMARK: Readonly<Record<string, string>> = { TM: '™', SM: '℠', '®': '®', '©': '©' };
const NOTE_BASE = /(?:\p{L}{3,}|[.,;:!?"'”’»])$/u;
const NOTE_NEXT = /^[\s.,;:!?)\]}"'”’»]/u;
const ALNUM_START = /^[\p{L}\p{N}]/u;
const ALNUM_END = /[\p{L}\p{N}]$/u;

/** Joins adjacent same-shift runs, so a superscript "1" followed by "0" reads as one "10". */
function merged(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const g of segs) {
    if (g.s === '') continue;
    const last = out[out.length - 1];
    if (last && !last.math && !g.math && last.sh === g.sh) last.s += g.s;
    else out.push({ ...g });
  }
  return out;
}

/**
 * Applies baseline shifts: a superscript with no text before it, or after a word or punctuation, is a footnote
 * marker `[2]`; otherwise it is an exponent `x^2`, and a subscript is `x_i`. Ordinals and trademark signs are
 * glued as plain text. `plain` is the unshifted, non-math text, for direction detection.
 */
function render(raw: Seg[]): { text: string; plain: string } {
  const segs = merged(raw);
  let text = '';
  let plain = '';
  segs.forEach((g, i) => {
    if (g.sh === 0) {
      text += g.s;
      if (!g.math) plain += g.s;
      return;
    }
    const lead = /^\s*/.exec(g.s)?.[0] ?? '';
    const trail = /\s*$/.exec(g.s)?.[0] ?? '';
    const core = g.s.trim();
    text += lead;
    const next = trail === '' ? (segs[i + 1]?.s ?? '') : trail;
    const base = text !== '' && !/\s$/.test(text);
    let piece: string;
    let slot = false;
    const glued =
      g.sh > 0 && base ? (TRADEMARK[core] ?? (/\p{N}$/u.test(text) && ORDINAL.has(core) ? core : '')) : '';
    if (glued !== '') piece = glued;
    else if (g.sh > 0 && MARKER.test(core) && !base)
      piece = next !== '' && !/^\s/.test(next) ? `[${core}] ` : `[${core}]`;
    else if (g.sh > 0 && MARKER.test(core) && NOTE_BASE.test(text) && (next === '' || NOTE_NEXT.test(next))) {
      piece = `[${core}]`;
    } else if (!base) piece = core;
    else {
      piece = `${g.sh > 0 ? '^' : '_'}${group(core)}`;
      slot = ALNUM_END.test(piece) && trail === '' && segs[i + 1]?.sh === 0 && ALNUM_START.test(next);
    }
    text += slot ? `${piece} ` : piece;
    text += trail;
  });
  return { text, plain };
}

/**
 * Normalises line breaks (including NEL, U+2028 and U+2029), drops bidi controls, the BOM, C1 and C0 controls (keeping tab and newline, and the
 * joiners ZWJ/ZWNJ), trims line ends but keeps leading spaces (code indentation). Whitespace-only -> ''.
 */
export function cleanText(s: string): string {
  const t = s
    .replace(/\r\n?/g, '\n')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the vertical tab is PowerPoint's soft line break.
    .replace(/\u000B/g, '\n')
    // NEL and the Unicode line and paragraph separators are line breaks too; the other C1 controls are noise.
    .replace(/[\u0085\u2028\u2029]/g, '\n')
    .replace(/[\u0080-\u0084\u0086-\u009F]/g, '')
    .replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is exactly the point.
    .replace(/[\u0000-\u0008\u000C-\u001F\u007F]/g, '')
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .replace(/^\n+|\n+$/g, '');
  return t.trim() === '' ? '' : t;
}

/**
 * One a:p as text and its unshifted, non-math text. Runs are concatenated in XML (logical) order with no
 * separators, nothing reordered and no direction marks added, so Hebrew and English runs keep the order they
 * were typed in. Superscripts and subscripts follow the rules of `render`.
 */
export function paragraphParts(p: XNode, onMath: () => void): { text: string; plain: string } {
  const r = render(runs(p.children, onMath));
  return { text: cleanText(r.text), plain: r.plain };
}

/** One a:p as text; see `paragraphParts`. */
export function paragraphText(p: XNode, onMath: () => void): string {
  return paragraphParts(p, onMath).text;
}

/** True when the first letter of `text` is Hebrew or Arabic. */
export function letterRtl(text: string): boolean {
  const letter = /\p{L}/u.exec(text)?.[0];
  return letter !== undefined && /[\p{Script=Hebrew}\p{Script=Arabic}]/u.test(letter);
}

/** An explicit a:pPr@rtl: true, false, or undefined when absent. */
export function explicitRtl(p: XNode): boolean | undefined {
  const rtl = child(p, 'a:pPr')?.attrs.rtl;
  if (rtl === '1' || rtl === 'true') return true;
  if (rtl === '0' || rtl === 'false') return false;
  return undefined;
}

/** Paragraph direction: explicit a:pPr@rtl, else the first letter's script. */
export function isRtl(p: XNode, text: string): boolean {
  return explicitRtl(p) ?? letterRtl(text);
}

const on = (v: string | undefined): boolean => v === '1' || v === 'true';

/** a:tbl -> 'a | b | c' rows. Horizontal merge continuations are skipped; a vertical one stays as an empty cell so columns line up. Empty rows dropped, cells in logical order. */
export function tableText(tbl: XNode, onMath: () => void): string {
  const rows: string[] = [];
  for (const tr of children(tbl, 'a:tr')) {
    const cells: string[] = [];
    for (const tc of children(tr, 'a:tc')) {
      if (on(tc.attrs.hMerge)) continue;
      if (on(tc.attrs.vMerge)) {
        cells.push('');
        continue;
      }
      const body = child(tc, 'a:txBody');
      const parts = body ? children(body, 'a:p').map((p) => paragraphText(p, onMath)) : [];
      cells.push(
        parts
          .filter(Boolean)
          .join(' ')
          .replace(/\s*\n\s*/g, ' ')
          .trim(),
      );
    }
    if (cells.some(Boolean)) rows.push(cells.join(' | '));
  }
  return rows.join('\n');
}
