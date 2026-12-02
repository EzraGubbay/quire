// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { type LayoutEdge, type LayoutNode, layoutGraph } from './graph-layout';

const ring = (n: number): { nodes: LayoutNode[]; edges: LayoutEdge[] } => ({
  nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}` })),
  edges: Array.from({ length: n }, (_, i) => ({ from: `n${i}`, to: `n${(i + 1) % n}` })),
});

describe('layoutGraph', () => {
  it('gives identical output on every run', () => {
    const { nodes, edges } = ring(12);
    expect([...layoutGraph(nodes, edges)]).toEqual([...layoutGraph(nodes, edges)]);
  });

  it('returns pinned nodes at exactly their stored coordinates', () => {
    const { nodes, edges } = ring(6);
    const pinned = nodes.map((n, i) => (i < 2 ? { ...n, x: 40 + i * 500, y: -75 } : n));
    const out = layoutGraph(pinned, edges);
    expect(out.get('n0')).toEqual({ x: 40, y: -75 });
    expect(out.get('n1')).toEqual({ x: 540, y: -75 });
  });

  it('returns finite integers, ignores unknown edge ends and does not mutate its input', () => {
    const { nodes, edges } = ring(5);
    const before = JSON.stringify({ nodes, edges });
    const out = layoutGraph(nodes, [...edges, { from: 'n0', to: 'ghost' }]);
    expect(out.size).toBe(5);
    for (const p of out.values()) {
      expect(Number.isInteger(p.x)).toBe(true);
      expect(Number.isInteger(p.y)).toBe(true);
    }
    expect(JSON.stringify({ nodes, edges })).toBe(before);
  });

  it('keeps auto-placed 140x40 boxes from overlapping by more than 20%', () => {
    const { nodes, edges } = ring(12);
    const boxes = [...layoutGraph(nodes, edges).values()];
    for (let i = 0; i < boxes.length; i++)
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i] as { x: number; y: number };
        const b = boxes[j] as { x: number; y: number };
        const w = Math.max(0, 140 - Math.abs(a.x - b.x));
        const h = Math.max(0, 40 - Math.abs(a.y - b.y));
        expect((w * h) / (140 * 40)).toBeLessThanOrEqual(0.2);
      }
  });

  it('lays out 300 nodes and 1000 edges quickly (soft bound)', () => {
    const nodes = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}` }));
    const edges = Array.from({ length: 1000 }, (_, i) => ({
      from: `n${i % 300}`,
      to: `n${(i * 7 + 3) % 300}`,
    }));
    const t0 = performance.now();
    const out = layoutGraph(nodes, edges);
    const ms = performance.now() - t0;
    console.info(`layoutGraph 300 nodes / 1000 edges: ${Math.round(ms)} ms`);
    expect(out.size).toBe(300);
    expect(ms).toBeLessThan(1500);
  });
});
