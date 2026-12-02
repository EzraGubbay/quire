import { describe, expect, it } from 'vitest';
import { gateIndex, shownThrough, type TypedIndex } from './indexes';

const where = undefined;
const rel: TypedIndex = {
  kind: 'relations',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1, x: 0, y: 0, where },
      { id: 'b', label: 'Beta', unit: 2, x: 1, y: 0, where },
      { id: 'c', label: 'Gamma', unit: 4, x: 2, y: 0, where },
    ],
    relations: [
      { id: 'r1', type: 'proved', unit: 2, nodes: ['a', 'b'], title: 'One', why: 'x', where },
      { id: 'r2', type: 'open', unit: 3, nodes: ['a', 'c'], title: 'Two', why: 'x', where },
      { id: 'r3', type: 'open', unit: 5, nodes: ['a'], title: 'Three', why: 'x', where },
    ],
  },
};
const graph: TypedIndex = {
  kind: 'graph',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1, where },
      { id: 'b', label: 'Beta', unit: 3, where },
    ],
    edges: [
      { from: 'a', to: 'b', unit: 1, label: 'to', where },
      { from: 'a', to: 'a', unit: 1, label: 'self', where },
    ],
  },
};
const matrix: TypedIndex = {
  kind: 'matrix',
  data: {
    rows: [
      { id: 'r1', label: 'Row 1', unit: 1, where },
      { id: 'r2', label: 'Row 2', unit: 3, where },
    ],
    cols: [{ id: 'c1', label: 'Col 1' }],
    cells: [
      { row: 'r1', col: 'c1', value: 'yes' },
      { row: 'r2', col: 'c1', value: 'no' },
    ],
  },
};
const tree: TypedIndex = {
  kind: 'tree',
  data: {
    units: [
      { unit: 1, title: 'One', sections: [] },
      { unit: 2, title: 'Two', sections: [] },
      { unit: 3, title: 'Three', sections: [] },
    ],
  },
};
const cards: TypedIndex = {
  kind: 'cards',
  data: {
    cards: [
      { unit: 1, title: 'A', cue: 'q', body: 'a', where },
      { unit: 2, title: 'B', cue: 'q', body: 'a', where },
    ],
  },
};

describe('shownThrough', () => {
  it('uses the marker, and everything when both are unset', () => {
    expect(shownThrough(null)).toBeNull();
    expect(shownThrough(3)).toBe(3);
    expect(shownThrough(3, null)).toBe(3);
  });
  it('lets a viewer narrow but never widen', () => {
    expect(shownThrough(5, 2)).toBe(2);
    expect(shownThrough(2, 5)).toBe(2);
    expect(shownThrough(null, 4)).toBe(4);
  });
});

describe('gateIndex', () => {
  it('returns everything for a null marker', () => {
    for (const i of [rel, graph, matrix, tree, cards])
      expect(gateIndex(i, null)).toEqual({ index: i, hidden: 0 });
  });
  it('keeps a unit equal to the marker and hides marker + 1 (tree)', () => {
    const at = gateIndex(tree, 2);
    expect(at.hidden).toBe(1);
    expect(at.index.kind === 'tree' && at.index.data.units.map((u) => u.unit)).toEqual([1, 2]);
    expect(gateIndex(tree, 3).hidden).toBe(0);
    expect(gateIndex(tree, 0).hidden).toBe(3);
  });
  it('drops a relation with a hidden node, counting nodes and relations (relations)', () => {
    const r = gateIndex(rel, 3);
    // node c (unit 4) hidden; r2 names c; r3 is unit 5.
    expect(r.hidden).toBe(1 + 2);
    expect(r.index.kind === 'relations' && r.index.data.relations.map((x) => x.id)).toEqual(['r1']);
    expect(r.index.kind === 'relations' && r.index.data.nodes.map((x) => x.id)).toEqual(['a', 'b']);
  });
  it('drops an edge with a hidden endpoint (graph)', () => {
    const r = gateIndex(graph, 2);
    expect(r.hidden).toBe(1 + 1);
    expect(r.index.kind === 'graph' && r.index.data.edges.map((e) => e.label)).toEqual(['self']);
  });
  it('drops cells with their rows and keeps columns (matrix)', () => {
    const r = gateIndex(matrix, 1);
    expect(r.hidden).toBe(1);
    expect(r.index.kind === 'matrix' && r.index.data.cells.map((c) => c.row)).toEqual(['r1']);
    expect(r.index.kind === 'matrix' && r.index.data.cols).toHaveLength(1);
  });
  it('counts hidden cards', () => {
    expect(gateIndex(cards, 1).hidden).toBe(1);
  });
  it('does not mutate its input', () => {
    const before = JSON.stringify(rel);
    gateIndex(rel, 1);
    expect(JSON.stringify(rel)).toBe(before);
  });
});
