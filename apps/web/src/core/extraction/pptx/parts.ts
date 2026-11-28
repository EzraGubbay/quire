import { cleanText, paragraphText } from './paragraph';
import { child, children, path, type XNode } from './xml';

/** Series names read from one chart; the rest are dropped. */
export const MAX_CHART_SERIES = 8;
/** A chart title or series name is cut to this many characters. */
export const MAX_CHART_LABEL_CHARS = 300;

/** Cuts `s` to `max` characters (code points, so no surrogate pair is split) and ends it with an ellipsis. */
export function clip(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : `${chars.slice(0, max).join('').trimEnd()}…`;
}

const noMath = (): void => {};
const collapse = (s: string): string => cleanText(s).replace(/\s+/g, ' ').trim();
const textOf = (n: XNode): string =>
  n.children.map((c) => (c.name === '#text' ? (c.text ?? '') : '')).join('');
/** Text of a rich-text element: its a:p paragraphs joined by a space. */
const richText = (rich: XNode | undefined): string =>
  rich
    ? children(rich, 'a:p')
        .map((p) => paragraphText(p, noMath))
        .join(' ')
    : '';

/** Cached text of a c:tx element: a rich title, a string reference's first cached point, or a literal c:v. */
function cText(tx: XNode | undefined): string {
  if (!tx) return '';
  const rich = child(tx, 'c:rich');
  if (rich) return richText(rich);
  const cached = path(tx, 'c:strRef', 'c:strCache', 'c:pt', 'c:v');
  const v = cached ?? child(tx, 'c:v');
  return v ? textOf(v) : '';
}

function chartTitle(root: XNode): string {
  return cText(path(root, 'c:chart', 'c:title', 'c:tx'));
}

function chartSeries(root: XNode): string[] {
  const plot = path(root, 'c:chart', 'c:plotArea');
  if (!plot) return [];
  return plot.children
    .filter((c) => c.name.startsWith('c:') && c.name.endsWith('Chart'))
    .flatMap((c) => children(c, 'c:ser'))
    .map((ser) => cText(child(ser, 'c:tx')));
}

/** Text of a cx:tx element: a rich title, or the literal cx:txData/cx:v. */
function cxText(tx: XNode | undefined): string {
  if (!tx) return '';
  const rich = child(tx, 'cx:rich');
  if (rich) return richText(rich);
  const v = path(tx, 'cx:txData', 'cx:v');
  return v ? textOf(v) : '';
}

/** Office 2016 chart (chartex): title and series names. */
function cxChart(root: XNode): { title: string; series: string[] } {
  const chart = child(root, 'cx:chart');
  const region = chart && path(chart, 'cx:plotArea', 'cx:plotAreaRegion');
  return {
    title: cxText(chart && path(chart, 'cx:title', 'cx:tx')),
    series: region ? children(region, 'cx:series').map((ser) => cxText(child(ser, 'cx:tx'))) : [],
  };
}

/** `[chart] Title; series: A, B`, `[chart] series: A, B`, `[chart] Title`, or '' when nothing is readable. */
function chartLine(title: string, series: string[]): string {
  const t = clip(collapse(title), MAX_CHART_LABEL_CHARS);
  const names = [
    ...new Set(series.map((s) => clip(collapse(s), MAX_CHART_LABEL_CHARS)).filter(Boolean)),
  ].slice(0, MAX_CHART_SERIES);
  const parts = [t, names.length > 0 ? `series: ${names.join(', ')}` : ''].filter(Boolean);
  return parts.length > 0 ? `[chart] ${parts.join('; ')}` : '';
}

/**
 * Title and series names of a chart part (c:chartSpace) or an Office 2016 chart part (cx:chartSpace) as one
 * `[chart] ...` line; '' for any other root or when nothing is readable.
 */
export function chartText(root: XNode): string {
  if (root.name === 'c:chartSpace') return chartLine(chartTitle(root), chartSeries(root));
  if (root.name === 'cx:chartSpace') {
    const { title, series } = cxChart(root);
    return chartLine(title, series);
  }
  return '';
}

/** Diagram nodes read from one SmartArt; the rest are dropped. */
export const MAX_DIAGRAM_NODES = 100;
/** Nesting levels of a SmartArt that are read; deeper nodes are dropped. */
export const MAX_DIAGRAM_DEPTH = 6;
/** A `[diagram]` block is cut to this many characters. */
export const MAX_DIAGRAM_CHARS = 1500;
/** Speaker notes are cut to this many characters. */
export const MAX_NOTES_CHARS = 2000;

interface DiagramItem {
  text: string;
  kids: DiagramItem[];
}

/** Layouts whose nodes are sequential steps. */
const PROCESS_LAYOUT = /process|cycle|chevron|arrow/i;

const itemTexts = (items: DiagramItem[]): string[] => items.flatMap((i) => [i.text, ...itemTexts(i.kids)]);

const outline = (items: DiagramItem[], depth: number): string[] =>
  items.flatMap((i) => [`${'  '.repeat(depth)}- ${i.text}`, ...outline(i.kids, depth + 1)]);

/**
 * Text of a SmartArt data model (dgm:dataModel) as a `[diagram]` block, or '' for any other root or when no
 * node has text. Nodes are the points of type node or asst (doc, pres, parTrans and sibTrans are layout
 * machinery); the tree comes from the parOf connections, children ordered by srcOrd. A process or cycle layout
 * reads as `A (a1; a2) -> B`, a flat list as `A; B`, a hierarchy as an indented outline.
 */
export function diagramText(root: XNode, onMath: () => void): string {
  if (root.name !== 'dgm:dataModel') return '';
  const points = new Map<string, { type: string; text: string; prSet?: XNode }>();
  let docId: string | undefined;
  for (const pt of children(path(root, 'dgm:ptLst') ?? root, 'dgm:pt')) {
    const id = pt.attrs.modelId;
    if (id === undefined) continue;
    const type = pt.attrs.type ?? 'node';
    const t = child(pt, 'dgm:t');
    const text = t
      ? collapse(
          children(t, 'a:p')
            .map((p) => paragraphText(p, onMath))
            .join(' '),
        )
      : '';
    points.set(id, { type, text, prSet: child(pt, 'dgm:prSet') });
    if (type === 'doc' && docId === undefined) docId = id;
  }
  const isNode = (id: string | undefined): boolean => {
    const t = id === undefined ? undefined : points.get(id)?.type;
    return t === 'node' || t === 'asst';
  };
  const kidsOf = new Map<string, { dest: string; ord: number; at: number }[]>();
  const hasParent = new Set<string>();
  children(path(root, 'dgm:cxnLst') ?? root, 'dgm:cxn').forEach((c, at) => {
    const { srcId, destId } = c.attrs;
    if ((c.attrs.type ?? 'parOf') !== 'parOf' || srcId === undefined || destId === undefined) return;
    if (!isNode(destId) || (srcId !== docId && !isNode(srcId))) return;
    const ord = Number(c.attrs.srcOrd);
    const list = kidsOf.get(srcId) ?? [];
    list.push({ dest: destId, ord: Number.isFinite(ord) ? ord : 0, at });
    kidsOf.set(srcId, list);
    hasParent.add(destId);
  });
  const ordered = (id: string): string[] =>
    (kidsOf.get(id) ?? []).sort((a, b) => a.ord - b.ord || a.at - b.at).map((k) => k.dest);
  const topIds =
    docId !== undefined && kidsOf.has(docId)
      ? ordered(docId)
      : [...points].filter(([id]) => isNode(id) && !hasParent.has(id)).map(([id]) => id);

  let count = 0;
  // Every visit counts, empty nodes included, so a long chain of empty points cannot recurse deep.
  let visits = 0;
  const seen = new Set<string>();
  // A node without text is skipped and its children stay at the same depth.
  const build = (ids: string[], depth: number): DiagramItem[] => {
    const out: DiagramItem[] = [];
    for (const id of ids) {
      if (depth > MAX_DIAGRAM_DEPTH || count >= MAX_DIAGRAM_NODES || ++visits > MAX_DIAGRAM_NODES * 10) break;
      if (seen.has(id)) continue;
      seen.add(id);
      const text = points.get(id)?.text ?? '';
      if (text === '') {
        out.push(...build(ordered(id), depth));
        continue;
      }
      count++;
      out.push({ text, kids: build(ordered(id), depth + 1) });
    }
    return out;
  };
  const items = build(topIds, 1);
  if (items.length === 0) return '';

  const doc = docId === undefined ? undefined : points.get(docId)?.prSet;
  const isProcess =
    doc?.attrs.loCatId === 'process' ||
    doc?.attrs.loCatId === 'cycle' ||
    PROCESS_LAYOUT.test(doc?.attrs.loTypeId ?? '');
  const hierarchical = items.some((i) => i.kids.length > 0);
  const body = isProcess
    ? items
        .map((i) => (i.kids.length > 0 ? `${i.text} (${itemTexts(i.kids).join('; ')})` : i.text))
        .join(' → ')
    : hierarchical
      ? `\n${outline(items, 0).join('\n')}`
      : items.map((i) => i.text).join('; ');
  return clip(body.startsWith('\n') ? `[diagram]${body}` : `[diagram] ${body}`, MAX_DIAGRAM_CHARS);
}

/**
 * Speaker notes of a notes slide (p:notes): the paragraphs of its top-level body placeholders, one per line.
 * The slide image, slide number and other placeholders are not notes. '' for any other root or when empty.
 */
export function notesText(root: XNode): string {
  if (root.name !== 'p:notes') return '';
  const tree = path(root, 'p:cSld', 'p:spTree');
  if (!tree) return '';
  const lines = children(tree, 'p:sp')
    .filter((sp) => path(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph')?.attrs.type === 'body')
    .flatMap((sp) => {
      const body = child(sp, 'p:txBody');
      return body ? children(body, 'a:p').map((p) => paragraphText(p, noMath)) : [];
    })
    .filter((l) => l !== '');
  return clip(lines.join('\n'), MAX_NOTES_CHARS);
}
