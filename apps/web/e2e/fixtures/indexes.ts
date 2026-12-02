// Synthetic index data for the Indexes e2e specs. Units 1-3 line up with three lectures; the unit-3 body text is a
// marker string the gate test searches the raw page for.
export const HIDDEN_BODY = 'gamma-hidden-body';

export const treeIndex = {
  key: 'lecture-tree',
  kind: 'tree',
  title: 'Lecture tree',
  data: {
    units: [
      {
        unit: 1,
        title: 'Unit Alpha',
        sections: [
          {
            title: 'Basics',
            items: [
              {
                type: 'definition',
                title: 'Alpha item',
                body: 'alpha body',
                where: { kind: 'lecture', number: 1 },
              },
            ],
          },
        ],
      },
      {
        unit: 2,
        title: 'Unit Beta',
        sections: [{ title: 'Basics', items: [{ type: 'theorem', title: 'Beta item', body: 'beta body' }] }],
      },
      {
        unit: 3,
        title: 'Unit Gamma',
        sections: [{ title: 'Basics', items: [{ type: 'lemma', title: 'Gamma item', body: HIDDEN_BODY }] }],
      },
    ],
  },
} as const;

// Three nodes in a row, one per lecture. The unit-3 node and relation are the ones the gate hides at marker 2.
export const HIDDEN_WHY = 'open-relation-hidden-why';
export const relationsIndex = {
  key: 'result-map',
  kind: 'relations',
  title: 'Result map',
  data: {
    nodes: [
      { id: 'a', label: 'Node Alpha', unit: 1, x: 0, y: 0 },
      { id: 'b', label: 'Node Beta', sub: 'second', unit: 2, x: 300, y: 0 },
      { id: 'c', label: 'Node Gamma', unit: 3, x: 600, y: 0 },
    ],
    relations: [
      {
        id: 'r1',
        type: 'proved',
        unit: 2,
        nodes: ['a', 'b'],
        title: 'Alpha reaches Beta',
        why: 'proved-relation-why',
      },
      { id: 'r2', type: 'open', unit: 3, nodes: ['b', 'c'], title: 'Beta versus Gamma', why: HIDDEN_WHY },
    ],
  },
} as const;

// Three cards, one per lecture. The unit-3 card is the one the gate hides at marker 2.
export const HIDDEN_CARD_TITLE = 'Gamma technique';
export const HIDDEN_CARD_BODY = 'gamma-card-hidden-body';
export const cardsIndex = {
  key: 'techniques',
  kind: 'cards',
  title: 'Techniques',
  data: {
    cards: [
      {
        unit: 1,
        title: 'Alpha technique',
        cue: 'alpha-cue-text',
        body: 'alpha-move-body',
        fields: [
          { name: 'Idea', value: 'alpha-idea' },
          { name: 'Algorithm', value: 'alpha-algorithm' },
          { name: 'Correctness', value: 'alpha-correctness' },
          { name: 'Time', value: 'alpha-time' },
        ],
      },
      { unit: 2, title: 'Beta technique', cue: 'beta-cue-text', body: 'beta-move-body' },
      { unit: 3, title: HIDDEN_CARD_TITLE, cue: 'gamma-cue-text', body: HIDDEN_CARD_BODY },
    ],
  },
} as const;

// A reduction graph with no stored positions (the server lays it out). Node C and the B-to-C edge are in unit 3, which
// the gate hides at marker 2.
export const HIDDEN_EDGE_LABEL = 'gamma-hidden-edge-label';
export const HIDDEN_EDGE_BODY = 'gamma-hidden-edge-body';
export const graphIndex = {
  key: 'reductions',
  kind: 'graph',
  title: 'Reductions',
  data: {
    nodes: [
      { id: 'a', label: 'Problem Alpha', unit: 1 },
      { id: 'b', label: 'Problem Beta', unit: 2 },
      { id: 'c', label: 'Problem Gamma', unit: 3 },
    ],
    edges: [
      { from: 'a', to: 'b', unit: 2, label: 'beta-edge-label', body: 'beta-edge-body' },
      { from: 'b', to: 'c', unit: 3, label: HIDDEN_EDGE_LABEL, body: HIDDEN_EDGE_BODY },
    ],
  },
} as const;

// A matrix with enough columns to scroll sideways on a phone. The unit-3 row is the one the gate hides at marker 2.
export const HIDDEN_ROW_LABEL = 'Gamma sort';
export const HIDDEN_ROW_VALUE = 'gamma-row-hidden-value';
const MATRIX_COLS = ['Time', 'Space', 'Stable', 'In place', 'Adaptive', 'Online', 'Parallel', 'Cache use'];
export const matrixIndex = {
  key: 'properties',
  kind: 'matrix',
  title: 'Properties',
  data: {
    rows: [
      { id: 'alpha', label: 'Alpha sort', unit: 1 },
      { id: 'beta', label: 'Beta sort', unit: 2 },
      { id: 'gamma', label: HIDDEN_ROW_LABEL, unit: 3 },
    ],
    cols: MATRIX_COLS.map((label, i) => ({ id: `c${i}`, label })),
    cells: [
      { row: 'alpha', col: 'c0', value: 'alpha-time-value', note: 'alpha-time-note' },
      { row: 'alpha', col: 'c1', value: 'alpha-space-value' },
      { row: 'beta', col: 'c0', value: 'beta-time-value' },
      { row: 'beta', col: 'c2', value: 'beta-stable-value' },
      { row: 'gamma', col: 'c0', value: HIDDEN_ROW_VALUE },
    ],
  },
} as const;
