// Pure geometry for the relation map: node boxes, the fitted view, how each relation is drawn, and which node an
// arrow key moves to. Kind-neutral, so the later graph view can reuse it. No React, no DOM.
import type { RELATION_TYPES } from '@quire/shared';

export type RelationType = (typeof RELATION_TYPES)[number];

export const MIN_K = 0.2;
export const MAX_K = 2;

/** Default node size. `x,y` in the data is the box's top-left corner. */
export const NODE_W = 140;
export const NODE_H = 40;
export const NODE_H_SUB = 52;

export interface NodeLike {
  id: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  sub?: string;
}
export interface Box {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
export interface View {
  k: number;
  tx: number;
  ty: number;
}
export interface Size {
  w: number;
  h: number;
}
export interface RelationLike {
  id: string;
  type: RelationType;
  nodes: string[];
}

export const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));

export function nodeBox(n: NodeLike): Box {
  return { id: n.id, x: n.x, y: n.y, w: n.w ?? NODE_W, h: n.h ?? (n.sub ? NODE_H_SUB : NODE_H) };
}

export function bounds(boxes: Box[]): Bounds | null {
  if (boxes.length === 0) return null;
  return {
    minX: Math.min(...boxes.map((b) => b.x)),
    minY: Math.min(...boxes.map((b) => b.y)),
    maxX: Math.max(...boxes.map((b) => b.x + b.w)),
    maxY: Math.max(...boxes.map((b) => b.y + b.h)),
  };
}

/** The view that centres `b` in `size` with `pad` px around it, zoom clamped to [MIN_K, MAX_K]. */
export function fitView(b: Bounds | null, size: Size, pad = 24): View {
  if (!b || size.w <= 0 || size.h <= 0) return { k: 1, tx: 0, ty: 0 };
  const bw = Math.max(1, b.maxX - b.minX);
  const bh = Math.max(1, b.maxY - b.minY);
  const k = clampK(Math.min((size.w - 2 * pad) / bw, (size.h - 2 * pad) / bh));
  return {
    k,
    tx: (size.w - bw * k) / 2 - b.minX * k,
    ty: (size.h - bh * k) / 2 - b.minY * k,
  };
}

export interface Point {
  x: number;
  y: number;
}
export interface RelationShape {
  id: string;
  type: RelationType;
  kind: 'corner' | 'line' | 'curve' | 'hub';
  /** SVG path data, one entry per stroke (a hub has one spoke per node). Empty for a corner badge. */
  paths: string[];
  /** Where the badge is centred, in world coordinates. */
  badge: Point;
  /** Parallel-curve offset in px for two-node relations; 0 otherwise. */
  offset: number;
}

const centre = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const CURVE_STEP = 14;
const BADGE_STACK = 22;

/**
 * How each relation is drawn. One node: a badge at the node's top-right corner, later relations stacking below.
 * Two nodes: a line between centres; parallel relations on the same pair bow apart as quadratic curves. Three or
 * more: spokes from the centroid of the node centres, with the badge at the centroid. Relations naming an unknown
 * node are skipped. Output follows the order of `relations`.
 */
export function relationShapes(nodes: NodeLike[], relations: RelationLike[]): RelationShape[] {
  const boxes = new Map(nodes.map((n) => [n.id, nodeBox(n)]));
  const resolved = relations.map((r) => {
    const ids = [...new Set(r.nodes)];
    const bs = ids.map((id) => boxes.get(id));
    return { r, ids, bs: bs.every((b): b is Box => !!b) ? (bs as Box[]) : null };
  });
  const pairCount = new Map<string, number>();
  const pairSeen = new Map<string, number>();
  const cornerSeen = new Map<string, number>();
  const pairKey = (ids: string[]) => [...ids].sort().join('\u0000');
  for (const { ids, bs } of resolved)
    if (bs && ids.length === 2) pairCount.set(pairKey(ids), (pairCount.get(pairKey(ids)) ?? 0) + 1);

  const out: RelationShape[] = [];
  for (const { r, ids, bs } of resolved) {
    if (!bs || bs.length === 0) continue;
    if (bs.length === 1) {
      const b = bs[0] as Box;
      const i = cornerSeen.get(b.id) ?? 0;
      cornerSeen.set(b.id, i + 1);
      out.push({
        id: r.id,
        type: r.type,
        kind: 'corner',
        paths: [],
        badge: { x: b.x + b.w, y: b.y + i * BADGE_STACK },
        offset: 0,
      });
    } else if (bs.length === 2) {
      // Order the pair by id so the bow direction does not depend on how each relation lists its nodes.
      const [a, b] = ([...bs] as Box[]).sort((p, q) => (p.id < q.id ? -1 : 1));
      const key = pairKey(ids);
      const n = pairCount.get(key) ?? 1;
      const i = pairSeen.get(key) ?? 0;
      pairSeen.set(key, i + 1);
      const offset = CURVE_STEP * (i - (n - 1) / 2);
      const p = centre(a as Box);
      const q = centre(b as Box);
      const mid = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
      if (offset === 0) {
        out.push({
          id: r.id,
          type: r.type,
          kind: 'line',
          paths: [`M${p.x} ${p.y}L${q.x} ${q.y}`],
          badge: mid,
          offset,
        });
        continue;
      }
      const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
      const c = { x: mid.x + (-(q.y - p.y) / len) * offset, y: mid.y + ((q.x - p.x) / len) * offset };
      out.push({
        id: r.id,
        type: r.type,
        kind: 'curve',
        paths: [`M${p.x} ${p.y}Q${c.x} ${c.y} ${q.x} ${q.y}`],
        // A quadratic's midpoint (t = 0.5) is a quarter of each end plus half the control point.
        badge: { x: 0.25 * p.x + 0.5 * c.x + 0.25 * q.x, y: 0.25 * p.y + 0.5 * c.y + 0.25 * q.y },
        offset,
      });
    } else {
      const cs = bs.map(centre);
      const hub = {
        x: cs.reduce((t, c) => t + c.x, 0) / cs.length,
        y: cs.reduce((t, c) => t + c.y, 0) / cs.length,
      };
      out.push({
        id: r.id,
        type: r.type,
        kind: 'hub',
        paths: cs.map((c) => `M${hub.x} ${hub.y}L${c.x} ${c.y}`),
        badge: hub,
        offset: 0,
      });
    }
  }
  return out;
}

export type Direction = 'left' | 'right' | 'up' | 'down';

/**
 * The nearest node from `fromId` in a direction, or null at an edge. A candidate must lie inside the 90 degree cone
 * around the direction; the score is the distance along the axis plus twice the perpendicular offset.
 */
export function nextNodeInDirection(boxes: Box[], fromId: string, dir: Direction): string | null {
  const from = boxes.find((b) => b.id === fromId);
  if (!from) return null;
  const f = centre(from);
  let best: { id: string; score: number } | null = null;
  for (const b of boxes) {
    if (b.id === fromId) continue;
    const c = centre(b);
    const dx = c.x - f.x;
    const dy = c.y - f.y;
    const along = dir === 'right' ? dx : dir === 'left' ? -dx : dir === 'down' ? dy : -dy;
    const across = Math.abs(dir === 'left' || dir === 'right' ? dy : dx);
    if (along <= 0 || across > along) continue;
    const score = along + 2 * across;
    if (!best || score < best.score) best = { id: b.id, score };
  }
  return best?.id ?? null;
}
