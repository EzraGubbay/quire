import { describe, expect, it } from 'vitest';
import {
  bounds,
  fitView,
  MAX_K,
  MIN_K,
  nextNodeInDirection,
  nodeBox,
  relationShapes,
} from './relations-geometry';

describe('nodeBox', () => {
  it('defaults to 140 by 40, or 52 high with a sub line, and keeps x,y as the top-left corner', () => {
    expect(nodeBox({ id: 'a', x: 10, y: 20 })).toEqual({ id: 'a', x: 10, y: 20, w: 140, h: 40 });
    expect(nodeBox({ id: 'a', x: 10, y: 20, sub: 'more' }).h).toBe(52);
    expect(nodeBox({ id: 'a', x: 0, y: 0, w: 90, h: 30, sub: 'more' })).toMatchObject({ w: 90, h: 30 });
  });
});

describe('fitView', () => {
  it('centres the bounds and clamps the zoom', () => {
    const b = bounds([nodeBox({ id: 'a', x: 100, y: 100 }), nodeBox({ id: 'b', x: 400, y: 300 })]);
    const v = fitView(b, { w: 800, h: 600 }, 0);
    const mid = { x: (100 + 540) / 2, y: (100 + 340) / 2 };
    expect(mid.x * v.k + v.tx).toBeCloseTo(400);
    expect(mid.y * v.k + v.ty).toBeCloseTo(300);
    expect(fitView(bounds([nodeBox({ id: 'a', x: 0, y: 0 })]), { w: 5000, h: 5000 }).k).toBe(MAX_K);
    const wide = bounds([nodeBox({ id: 'a', x: 0, y: 0 }), nodeBox({ id: 'b', x: 90_000, y: 0 })]);
    expect(fitView(wide, { w: 400, h: 300 }).k).toBe(MIN_K);
    expect(fitView(null, { w: 400, h: 300 })).toEqual({ k: 1, tx: 0, ty: 0 });
  });
});

const nodes = [
  { id: 'a', x: 0, y: 0 },
  { id: 'b', x: 300, y: 0 },
  { id: 'c', x: 150, y: 300 },
];

describe('relationShapes', () => {
  it('offsets three parallel relations by -14, 0 and 14', () => {
    const rels = ['r1', 'r2', 'r3'].map((id) => ({ id, type: 'proved' as const, nodes: ['a', 'b'] }));
    const shapes = relationShapes(nodes, rels);
    expect(shapes.map((s) => s.offset)).toEqual([-14, 0, 14]);
    expect(shapes.map((s) => s.kind)).toEqual(['curve', 'line', 'curve']);
    // The straight one's badge is the midpoint of the centres.
    expect(shapes[1]?.badge).toEqual({ x: 220, y: 20 });
    // The bowed ones sit on opposite sides of it.
    expect((shapes[0]?.badge.y ?? 0) < 20 !== (shapes[2]?.badge.y ?? 0) < 20).toBe(true);
  });

  it('puts the hub of a three-node relation at the centroid of the node centres', () => {
    const [s] = relationShapes(nodes, [{ id: 'r', type: 'open', nodes: ['a', 'b', 'c'] }]);
    expect(s?.kind).toBe('hub');
    expect(s?.badge).toEqual({ x: (70 + 370 + 220) / 3, y: (20 + 20 + 320) / 3 });
    expect(s?.paths).toHaveLength(3);
  });

  it('stacks single-node badges at the top-right corner', () => {
    const shapes = relationShapes(nodes, [
      { id: 'r1', type: 'open', nodes: ['a'] },
      { id: 'r2', type: 'proved', nodes: ['a'] },
    ]);
    expect(shapes.map((s) => s.kind)).toEqual(['corner', 'corner']);
    expect(shapes[0]?.badge).toEqual({ x: 140, y: 0 });
    expect(shapes[1]?.badge.x).toBe(140);
    expect(shapes[1]?.badge.y).toBeGreaterThan(0);
  });

  it('skips a relation that names an unknown node', () => {
    expect(relationShapes(nodes, [{ id: 'r', type: 'open', nodes: ['a', 'zz'] }])).toEqual([]);
  });
});

describe('nextNodeInDirection', () => {
  const boxes = nodes.map(nodeBox);
  it('picks the nearest node inside the cone and returns null at an edge', () => {
    expect(nextNodeInDirection(boxes, 'a', 'right')).toBe('b');
    expect(nextNodeInDirection(boxes, 'b', 'left')).toBe('a');
    expect(nextNodeInDirection(boxes, 'a', 'down')).toBe('c');
    expect(nextNodeInDirection(boxes, 'a', 'left')).toBeNull();
    expect(nextNodeInDirection(boxes, 'a', 'up')).toBeNull();
    // c is below-right of a by more sideways than down: not in the down cone of b's row neighbours.
    expect(nextNodeInDirection(boxes, 'c', 'right')).toBeNull();
  });

  it('prefers the aligned node over a nearer but off-axis one', () => {
    const bs = [
      { id: 's', x: 0, y: 0, w: 10, h: 10 },
      { id: 'near', x: 40, y: 38, w: 10, h: 10 },
      { id: 'far', x: 100, y: 0, w: 10, h: 10 },
    ];
    expect(nextNodeInDirection(bs, 's', 'right')).toBe('far');
  });
});
