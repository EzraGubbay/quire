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
