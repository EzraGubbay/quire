import { child, children, type XNode } from './xml';

export const MAX_OMML_DEPTH = 64;
export const MAX_OMML_CHARS = 2000;

export interface OmmlOptions {
  /** Picks the mc:AlternateContent branch; paragraph.ts passes its mcBranch. Default: mc:Fallback children. */
  mcBranch?: (alt: XNode) => XNode[];
}

// ECMA-376 defaults for the properties an equation may leave out.
const DEFAULT_BEG = '(';
const DEFAULT_END = ')';
const DEFAULT_SEP = '|';
const DEFAULT_NARY = '∫';
const DEFAULT_ACCENT = '\u0302';
const DEFAULT_GROUP_CHR = '⏟';

const ACCENT_NAMES: ReadonlyMap<string, string> = new Map([
  ['\u0302', 'hat'],
  ['^', 'hat'],
  ['\u0303', 'tilde'],
  ['~', 'tilde'],
  ['\u0304', 'bar'],
  ['\u0305', 'bar'],
  ['¯', 'bar'],
  ['\u0307', 'dot'],
  ['\u0308', 'ddot'],
  ['\u20D7', 'vec'],
  ['→', 'vec'],
]);

const PAIRS: Readonly<Record<string, string>> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '⟨': '⟩',
  '⌈': '⌉',
  '⌊': '⌋',
};
const NUMBER = /^\p{N}+(?:[.,]\p{N}+)*$/u;
const SYMBOL = /^\S\p{M}*['′″‴]*$/u;
const WORD = /^\p{L}+$/u;
const SINGLE = /^\S\p{M}*$/u;
const COMBINING = /^\p{M}$/u;
const OP = /[\s+\-−=<>≤≥≠±∓·⋅×*/÷]/u;
const FRAC_PREV = /[\p{L}\p{N}\p{M})\]}⟩⌉⌋]$/u;
const FRAC_NEXT = /^[\p{L}\p{N}([{⟨⌈⌊√]/u;
const ALNUM_START = /^[\p{L}\p{N}]/u;
const ALNUM_END = /[\p{L}\p{N}]$/u;
// Presentational math alphanumerics (bold, italic, sans, monospace, styled Greek and digits) fold to plain
// letters; script, fraktur and double-struck are kept because they carry meaning.
const FOLD = /[\u{1D400}-\u{1D49B}\u{1D5A0}-\u{1D7FF}ℎ]/gu;

const foldMath = (s: string): string => s.replace(FOLD, (c) => c.normalize('NFKC'));

function enclosed(s: string): boolean {
  if (s.length < 2) return false;
  const open = s.charAt(0);
  const last = s.charAt(s.length - 1);
  if (open === '|' || open === '‖') {
    return last === open && s.split(open).length === 3;
  }
  const close = PAIRS[open];
  if (close === undefined || last !== close) return false;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i === s.length - 1;
    }
  }
  return false;
}

const isAtom = (s: string): boolean => NUMBER.test(s) || SYMBOL.test(s) || enclosed(s);
const isBaseAtom = (s: string): boolean => isAtom(s) || WORD.test(s);
export const group = (s: string): string => (isAtom(s) ? s : `(${s})`);
const baseGroup = (s: string): string => (s === '' || isBaseAtom(s) ? s : `(${s})`);

const isProp = (name: string): boolean => /Pr$/.test(name.slice(name.indexOf(':') + 1));

/** ST_OnOff child of a property element: absent -> default; present without a value -> on. */
function onOff(pr: XNode | undefined, name: string, dflt: boolean): boolean {
  const el = pr ? child(pr, name) : undefined;
  if (!el) return dflt;
  const v = el.attrs['m:val'];
  if (v === undefined) return true;
  if (/^(on|1|true)$/i.test(v)) return true;
  if (/^(off|0|false)$/i.test(v)) return false;
  return dflt;
}

/** A character property: element absent or without a value -> default; an empty value means no character. */
function chrVal(pr: XNode | undefined, name: string, dflt: string): string {
  const el = pr ? child(pr, name) : undefined;
  return el?.attrs['m:val'] ?? dflt;
}

interface Ctx {
  depth: number;
  left: number;
  truncated: boolean;
  mcBranch: (alt: XNode) => XNode[];
}
interface Out {
  s: string;
  /** Fraction written with '/': parenthesised next to letters, digits and brackets. */
  frac?: boolean;
  /** Ends with a bare script or radicand: a following letter or digit needs a space. */
  slot?: boolean;
}
const EMPTY: Out = { s: '' };

function textOf(n: XNode): string {
  let s = '';
  for (const c of n.children) if (c.name === '#text') s += c.text ?? '';
  return s;
}

/** Charges the shared text budget; returns the part of `s` that still fits. */
function take(s: string, c: Ctx): string {
  const t = foldMath(s);
  if (t.length <= c.left) {
    c.left -= t.length;
    return t;
  }
  c.truncated = true;
  const cut = t.slice(0, Math.max(c.left, 0)).replace(/[\uD800-\uDBFF]$/, '');
  c.left = 0;
  return cut;
}

/** All m:t text of a subtree, iteratively (no recursion), for subtrees past the depth cap. */
function flatText(root: XNode, c: Ctx): string {
  let s = '';
  const stack: XNode[] = [root];
  while (stack.length > 0 && c.left > 0) {
    const n = stack.pop() as XNode;
    if (n.name === 'm:t') s += take(textOf(n), c);
    else for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i] as XNode);
  }
  if (stack.length > 0) c.truncated = true;
  return s;
}

function concat(outs: Out[]): Out {
  const parts = outs.filter((o) => o.s !== '');
  let s = '';
  let prevSlot = false;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i] as Out;
    let t = p.s;
    if (p.frac) {
      const next = parts[i + 1]?.s ?? '';
      if (FRAC_PREV.test(s) || FRAC_NEXT.test(next)) t = `(${t})`;
    }
    if (prevSlot && ALNUM_START.test(t)) s += ' ';
    s += t;
    prevSlot = p.slot === true;
  }
  return { s };
}

const kids = (nodes: XNode[], c: Ctx): Out => concat(nodes.map((k) => lin(k, c)));
const slot = (n: XNode, name: string, c: Ctx): string => {
  const el = child(n, name);
  return el ? lin(el, c).s : '';
};
const scripted = (s: string): Out => ({ s, slot: ALNUM_END.test(s) });
const realKids = (n: XNode): XNode[] => n.children.filter((k) => k.name !== '#text' && !isProp(k.name));

function matrixRows(m: XNode, c: Ctx): string {
  return children(m, 'm:mr')
    .map((mr) =>
      children(mr, 'm:e')
        .map((e) => lin(e, c).s)
        .join(', '),
    )
    .join('; ');
}

function lin(n: XNode, c: Ctx): Out {
  if (n.name === '#text' || isProp(n.name)) return EMPTY;
  if (c.left <= 0) {
    c.truncated = true;
    return EMPTY;
  }
  if (c.depth >= MAX_OMML_DEPTH) return { s: flatText(n, c) };
  c.depth++;
  const out = element(n, c);
  c.depth--;
  return out;
}

function element(n: XNode, c: Ctx): Out {
  switch (n.name) {
    case 'm:r':
      return {
        s: children(n, 'm:t')
          .map((t) => take(textOf(t), c))
          .join(''),
      };
    case 'm:oMathPara':
      return {
        s: realKids(n)
          .map((k) => lin(k, c).s)
          .join('\n'),
      };
    case 'mc:AlternateContent':
      return kids(c.mcBranch(n), c);
    case 'm:f': {
      const num = slot(n, 'm:num', c);
      const den = slot(n, 'm:den', c);
      if (num === '' && den === '') return EMPTY;
      if (child(n, 'm:fPr') && child(child(n, 'm:fPr') as XNode, 'm:type')?.attrs['m:val'] === 'noBar') {
        return { s: `${group(num)} atop ${group(den)}` };
      }
      return { s: `${group(num)}/${group(den)}`, frac: true };
    }
    case 'm:d': {
      const pr = child(n, 'm:dPr');
      const beg = chrVal(pr, 'm:begChr', DEFAULT_BEG);
      const end = chrVal(pr, 'm:endChr', DEFAULT_END);
      const sep = chrVal(pr, 'm:sepChr', DEFAULT_SEP);
      const es = children(n, 'm:e');
      const only = es.length === 1 ? realKids(es[0] as XNode) : [];
      if (only.length === 1 && only[0]?.name === 'm:m') return { s: beg + matrixRows(only[0], c) + end };
      return { s: beg + es.map((e) => lin(e, c).s).join(sep) + end };
    }
    case 'm:sSup':
    case 'm:sSub': {
      const base = baseGroup(slot(n, 'm:e', c));
      const sc = slot(n, n.name === 'm:sSup' ? 'm:sup' : 'm:sub', c);
      return scripted(sc === '' ? base : `${base}${n.name === 'm:sSup' ? '^' : '_'}${group(sc)}`);
    }
    case 'm:sSubSup': {
      const base = baseGroup(slot(n, 'm:e', c));
      const sub = slot(n, 'm:sub', c);
      const sup = slot(n, 'm:sup', c);
      return scripted(`${base}${sub === '' ? '' : `_${group(sub)}`}${sup === '' ? '' : `^${group(sup)}`}`);
    }
    case 'm:sPre':
      return {
        s: `_(${slot(n, 'm:sub', c)})^(${slot(n, 'm:sup', c)})${slot(n, 'm:e', c)}`,
      };
    case 'm:rad': {
      const pr = child(n, 'm:radPr');
      const deg = slot(n, 'm:deg', c);
      const e = slot(n, 'm:e', c);
      if (deg === '' || onOff(pr, 'm:degHide', false)) return scripted(`√${group(e)}`);
      if (deg === '3') return scripted(`∛${group(e)}`);
      if (deg === '4') return scripted(`∜${group(e)}`);
      return { s: `√[${deg}](${e})` };
    }
    case 'm:nary': {
      const pr = child(n, 'm:naryPr');
      const sub = slot(n, 'm:sub', c);
      const sup = slot(n, 'm:sup', c);
      const e = slot(n, 'm:e', c);
      let s = chrVal(pr, 'm:chr', DEFAULT_NARY);
      if (sub !== '' && !onOff(pr, 'm:subHide', false)) s += `_${group(sub)}`;
      if (sup !== '' && !onOff(pr, 'm:supHide', false)) s += `^${group(sup)}`;
      return { s: e === '' ? s : `${s} ${e}` };
    }
    case 'm:func': {
      const name = slot(n, 'm:fName', c);
      const e = slot(n, 'm:e', c);
      if (e === '') return { s: name };
      if (enclosed(e)) return { s: name + e };
      return { s: OP.test(e) ? `${name}(${e})` : `${name} ${e}` };
    }
    case 'm:acc': {
      const chr = chrVal(
        n.children.find((k) => k.name === 'm:accPr'),
        'm:chr',
        DEFAULT_ACCENT,
      );
      const base = slot(n, 'm:e', c);
      if (base === '') return EMPTY;
      if (SINGLE.test(base) && COMBINING.test(chr)) return { s: base + chr };
      const name = ACCENT_NAMES.get(chr);
      return { s: name === undefined ? base + chr : `${name}(${base})` };
    }
    case 'm:bar': {
      const top = chrVal(child(n, 'm:barPr'), 'm:pos', 'bot') === 'top';
      const base = slot(n, 'm:e', c);
      if (base === '') return EMPTY;
      if (SINGLE.test(base)) return { s: base + (top ? '\u0304' : '\u0332') };
      return { s: `${top ? 'overline' : 'underline'}(${base})` };
    }
    case 'm:limLow':
    case 'm:limUpp': {
      const base = baseGroup(slot(n, 'm:e', c));
      const lim = slot(n, 'm:lim', c);
      return scripted(lim === '' ? base : `${base}${n.name === 'm:limLow' ? '_' : '^'}${group(lim)}`);
    }
    case 'm:groupChr': {
      const e = slot(n, 'm:e', c);
      return { s: e !== '' ? e : chrVal(child(n, 'm:groupChrPr'), 'm:chr', DEFAULT_GROUP_CHR) };
    }
    case 'm:phant':
      return onOff(child(n, 'm:phantPr'), 'm:show', true) ? kids(n.children, c) : EMPTY;
    case 'm:m':
      return { s: `[${matrixRows(n, c)}]` };
    case 'm:eqArr':
      return {
        s: children(n, 'm:e')
          .map((e) => lin(e, c).s)
          .join('\n'),
      };
    default:
      // Containers (a14:m, m:oMath, m:e, m:num, ...), m:box, m:borderBox and unknown elements: keep the text.
      return kids(n.children, c);
  }
}

/** One equation (a14:m, m:oMathPara, m:oMath or any OMML element) as readable linear text; '' if it has none. */
export function linearizeOmml(node: XNode, opts: OmmlOptions = {}): string {
  const c: Ctx = {
    depth: 0,
    left: MAX_OMML_CHARS,
    truncated: false,
    mcBranch: opts.mcBranch ?? ((alt) => child(alt, 'mc:Fallback')?.children ?? []),
  };
  const s = lin(node, c)
    .s.replace(/[ \t]+/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
  return c.truncated || s.length > MAX_OMML_CHARS ? `${s.slice(0, MAX_OMML_CHARS)}…` : s;
}
