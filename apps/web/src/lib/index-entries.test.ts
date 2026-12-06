import { gateIndex, type TypedIndex } from '@quire/shared';
import { describe, expect, it } from 'vitest';
import { indexUnits, walkEntries } from './index-entries';

const item = (title: string, body: string) => ({ type: 'theorem' as const, title, body });
const tree: TypedIndex = {
  kind: 'tree',
  data: {
    units: [
      { unit: 3, title: 'Unit Gamma', sections: [{ title: 'S', items: [item('Gamma item', 'gamma body')] }] },
      {
        unit: 1,
        title: 'Unit Alpha',
        sections: [{ title: 'S', items: [item('Alpha item', 'alpha body'), item('Alpha two', 'two')] }],
      },
      { unit: 2, title: 'Unit Beta', sections: [] },
    ],
  },
};
const relations: TypedIndex = {
  kind: 'relations',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1, x: 0, y: 0, body: 'alpha node' },
      { id: 'c', label: 'Gamma', unit: 3, x: 100, y: 0 },
    ],
    relations: [
      { id: 'r1', type: 'proved', unit: 3, nodes: ['a', 'c'], title: 'Alpha to Gamma', why: 'because' },
    ],
  },
};
const graph: TypedIndex = {
  kind: 'graph',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1 },
      { id: 'b', label: 'Beta', unit: 2 },
    ],
    edges: [
      { from: 'a', to: 'b', unit: 2, label: 'first' },
      { from: 'a', to: 'b', unit: 2, label: 'second' },
    ],
  },
};
const cards: TypedIndex = {
  kind: 'cards',
  data: {
    cards: [
      { unit: 1, title: 'Card one', cue: 'q', body: 'a' },
      { unit: 1, title: 'Card two', cue: 'q', body: 'a' },
    ],
  },
};
const matrix: TypedIndex = {
  kind: 'matrix',
  data: {
    rows: [{ id: 'r', label: 'Row Alpha', unit: 2 }],
    cols: [{ id: 'c', label: 'Col' }],
    cells: [{ row: 'r', col: 'c', value: 'x' }],
  },
};

describe('walkEntries', () => {
  it('yields titles for every kind, with unique keys', () => {
    for (const idx of [tree, relations, graph, cards, matrix]) {
      const entries = walkEntries(idx);
      expect(entries.length).toBeGreaterThan(0);
      for (const e of entries) expect(e.title.length).toBeGreaterThan(0);
      expect(new Set(entries.map((e) => e.key)).size).toBe(entries.length);
    }
  });

  it('yields the Markdown field of tree items and relations', () => {
    const md = Object.fromEntries(walkEntries(tree).map((e) => [e.key, e.md]));
    expect(md['t:1:0:0']).toBe('alpha body');
    expect(md['u:1']).toBeUndefined();
    const rel = Object.fromEntries(walkEntries(relations).map((e) => [e.key, e.md]));
    expect(rel['n:a']).toBe('alpha node');
    expect(rel['r:r1']).toBe('because');
  });

  it('keys of a gated index are a subset of the ungated keys, and the gated copy is not mutated', () => {
    const before = JSON.stringify(tree);
    const { index } = gateIndex(tree, 2);
    const full = new Set(walkEntries(tree).map((e) => e.key));
    const gated = walkEntries(index).map((e) => e.key);
    expect(gated.length).toBeLessThan(full.size);
    for (const k of gated) expect(full.has(k)).toBe(true);
    expect(gated).not.toContain('t:3:0:0');
    expect(JSON.stringify(tree)).toBe(before);
  });

  it('keeps relation keys stable when a node is gated away', () => {
    const { index } = gateIndex(relations, 1);
    expect(walkEntries(index).map((e) => e.key)).toEqual(['n:a']);
  });
});

describe('indexUnits', () => {
  it('returns distinct, ascending units', () => {
    expect(indexUnits(tree)).toEqual([1, 2, 3]);
    expect(indexUnits(cards)).toEqual([1]);
    expect(indexUnits(gateIndex(tree, 2).index)).toEqual([1, 2]);
  });
});
