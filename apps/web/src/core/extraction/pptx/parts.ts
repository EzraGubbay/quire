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
