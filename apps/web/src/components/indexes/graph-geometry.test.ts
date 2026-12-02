// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { EDGE_PAD, edgeShapes } from './graph-geometry';

const boxes = [
  { id: 'a', x: 0, y: 0, w: 140, h: 40 },
  { id: 'b', x: 400, y: 0, w: 140, h: 40 },
  { id: 'c', x: 0, y: 300, w: 140, h: 40 },
];
const num = /-?\d+(?:\.\d+)?/g;

describe('edgeShapes', () => {
  it('clips a straight edge to the grown border of both boxes', () => {
    const [s] = edgeShapes(boxes, [{ id: 'e', from: 'a', to: 'b' }]);
    expect(s?.kind).toBe('line');
    expect(s?.start.x).toBeCloseTo(140 + EDGE_PAD);
    expect(s?.end.x).toBeCloseTo(400 - EDGE_PAD);
    expect(s?.start.y).toBeCloseTo(20);
    const [v] = edgeShapes(boxes, [{ id: 'e', from: 'a', to: 'c' }]);
    expect(v?.start.y).toBeCloseTo(40 + EDGE_PAD);
    expect(v?.end.y).toBeCloseTo(300 - EDGE_PAD);
  });

  it('separates two A to B edges and one B to A edge', () => {
    const shapes = edgeShapes(boxes, [
      { id: 'e1', from: 'a', to: 'b' },
      { id: 'e2', from: 'a', to: 'b' },
      { id: 'e3', from: 'b', to: 'a' },
    ]);
    expect(new Set(shapes.map((s) => s.offset)).size).toBe(3);
    expect(new Set(shapes.map((s) => `${s.label.x},${s.label.y}`)).size).toBe(3);
    // All three measure from one side of the pair, so label order follows offset order, and the straight one stays on the line.
    const byOffset = [...shapes].sort((p, q) => p.offset - q.offset);
    expect(byOffset.map((s) => s.label.y)).toEqual([...byOffset.map((s) => s.label.y)].sort((p, q) => p - q));
    expect(byOffset[1]?.label.y).toBeCloseTo(20);
  });

  it('draws a self-loop as a cubic at the top-right of the box', () => {
    const [s] = edgeShapes(boxes, [{ id: 'l', from: 'a', to: 'a' }]);
    expect(s?.kind).toBe('loop');
    expect(s?.path).toMatch(/^M[^C]+C/);
    expect(s?.start.y).toBe(0);
    expect(s?.end.x).toBe(140);
    expect(s?.label.y).toBeLessThan(0);
  });

  it('puts the label at the middle of the curve', () => {
    const [s] = edgeShapes(boxes, [
      { id: 'e1', from: 'a', to: 'b' },
      { id: 'e2', from: 'a', to: 'b' },
    ]);
    const [x0, y0, cx, cy, x1, y1] = (s?.path.match(num) ?? []).map(Number) as number[];
    expect(s?.label.x).toBeCloseTo(0.25 * (x0 as number) + 0.5 * (cx as number) + 0.25 * (x1 as number));
    expect(s?.label.y).toBeCloseTo(0.25 * (y0 as number) + 0.5 * (cy as number) + 0.25 * (y1 as number));
  });

  it('gives finite values, even for stacked boxes, and skips unknown nodes', () => {
    const stacked = [
      { id: 'a', x: 10, y: 10, w: 140, h: 40 },
      { id: 'b', x: 10, y: 10, w: 140, h: 40 },
    ];
    const shapes = edgeShapes(stacked, [
      { id: 'e1', from: 'a', to: 'b' },
      { id: 'e2', from: 'a', to: 'ghost' },
      { id: 'e3', from: 'b', to: 'b' },
    ]);
    expect(shapes.map((s) => s.id)).toEqual(['e1', 'e3']);
    for (const s of shapes)
      for (const n of s.path.match(num) ?? []) expect(Number.isFinite(Number(n))).toBe(true);
  });
});
