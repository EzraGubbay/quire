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
