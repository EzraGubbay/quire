// Pure geometry for the graph map: where each directed edge starts, ends and puts its label chip. Reuses the
// kind-neutral box and point types of the relation map. No React, no DOM.
import type { Box, Point } from './relations-geometry';

/** Gap between a node's border and an arrow tip, so the arrowhead is not hidden under the node. */
export const EDGE_PAD = 4;
/** Sideways step between parallel edges on one pair of nodes. */
export const BOW_STEP = 18;
const LOOP_STEP = 14;

export interface GraphEdgeLike {
  id: string;
  from: string;
  to: string;
}
export interface EdgeShape {
  id: string;
  kind: 'line' | 'curve' | 'loop';
  /** SVG path data, drawn from the source towards the target. */
  path: string;
  /** Where the arrow leaves the source and where its tip meets the target, in world coordinates. */
  start: Point;
  end: Point;
  /** The curve at t = 0.5, where the label chip is centred. */
  label: Point;
  /** Sideways offset in px (0 for a straight line and for a loop). */
  offset: number;
}

const centre = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Where a ray from the box centre towards `to` leaves the box grown by `pad`. */
function clip(b: Box, to: Point, pad: number): Point {
  const c = centre(b);
  const dx = to.x - c.x;
  const dy = to.y - c.y;
  if (dx === 0 && dy === 0) return { x: c.x + b.w / 2 + pad, y: c.y };
  const t = Math.min(
    dx === 0 ? Number.POSITIVE_INFINITY : (b.w / 2 + pad) / Math.abs(dx),
    dy === 0 ? Number.POSITIVE_INFINITY : (b.h / 2 + pad) / Math.abs(dy),
  );
  return { x: c.x + dx * t, y: c.y + dy * t };
}

const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/**
 * How each edge is drawn, in the order of `edges`. A lone edge is a straight segment between the node centres,
 * clipped to both borders. Edges that share an unordered pair bow apart as quadratics, `BOW_STEP` px apart, measured
 * against one fixed direction for the pair so A to B and B to A separate too. A self-loop is a cubic at the box's
 * top-right corner. Edges naming an unknown node are skipped.
 */
export function edgeShapes(boxes: Box[], edges: GraphEdgeLike[]): EdgeShape[] {
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const total = new Map<string, number>();
  for (const e of edges)
    if (e.from !== e.to && byId.has(e.from) && byId.has(e.to))
      total.set(pairKey(e.from, e.to), (total.get(pairKey(e.from, e.to)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const loops = new Map<string, number>();
  const out: EdgeShape[] = [];
  for (const e of edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) continue;
    if (e.from === e.to) {
      const i = loops.get(e.from) ?? 0;
      loops.set(e.from, i + 1);
      const r = LOOP_STEP * i;
      const p0 = { x: a.x + a.w - 30, y: a.y };
      const p3 = { x: a.x + a.w, y: a.y + 12 };
      const p1 = { x: p0.x, y: p0.y - 44 - r };
      const p2 = { x: p3.x + 44 + r, y: p3.y };
      out.push({
        id: e.id,
        kind: 'loop',
        path: `M${p0.x} ${p0.y}C${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}`,
        start: p0,
        end: p3,
        label: {
          x: 0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x,
          y: 0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y,
        },
        offset: 0,
      });
      continue;
    }
    const key = pairKey(e.from, e.to);
    const n = total.get(key) ?? 1;
    const i = seen.get(key) ?? 0;
    seen.set(key, i + 1);
    const offset = BOW_STEP * (i - (n - 1) / 2);
    const ca = centre(a);
    const cb = centre(b);
    const mid = { x: (ca.x + cb.x) / 2, y: (ca.y + cb.y) / 2 };
    if (offset === 0) {
      const start = clip(a, cb, EDGE_PAD);
      const end = clip(b, ca, EDGE_PAD);
      out.push({
        id: e.id,
        kind: 'line',
        path: `M${start.x} ${start.y}L${end.x} ${end.y}`,
        start,
        end,
        label: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 },
        offset,
      });
      continue;
    }
    // One normal per pair (from the smaller id to the larger), so every edge of the pair measures from the same side.
    const [lo, hi] = e.from < e.to ? [ca, cb] : [cb, ca];
    const len = Math.hypot(hi.x - lo.x, hi.y - lo.y) || 1;
    const normal = { x: -(hi.y - lo.y) / len, y: (hi.x - lo.x) / len };
    // A quadratic's midpoint sits half way to its control point, so the control moves twice the offset.
    const c = { x: mid.x + normal.x * offset * 2, y: mid.y + normal.y * offset * 2 };
    const start = clip(a, c, EDGE_PAD);
    const end = clip(b, c, EDGE_PAD);
    out.push({
      id: e.id,
      kind: 'curve',
      path: `M${start.x} ${start.y}Q${c.x} ${c.y} ${end.x} ${end.y}`,
      start,
      end,
      label: { x: 0.25 * start.x + 0.5 * c.x + 0.25 * end.x, y: 0.25 * start.y + 0.5 * c.y + 0.25 * end.y },
      offset,
    });
  }
  return out;
}
