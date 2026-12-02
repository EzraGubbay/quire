import { describe, expect, it } from 'vitest';
import { INDEX_KEY_RE, INDEX_MAX_BYTES, type IndexKind, parseIndexData } from './indexes';

const FILE = '123e4567-e89b-42d3-a456-426614174000';

const fixtures: Record<IndexKind, unknown> = {
  tree: {
    units: [
      {
        unit: 1,
        title: 'Alpha',
        sub: 'Beta',
        sections: [
          {
            title: 'Gamma',
            items: [
              { type: 'definition', title: 'Delta', body: 'An $x$.', where: { kind: 'lecture', number: 1 } },
            ],
          },
        ],
      },
    ],
  },
  relations: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1, x: 0, y: 0 },
      { id: 'b', label: 'Beta', unit: 2, x: 10, y: 5, w: 40, h: 20 },
    ],
    relations: [{ id: 'r1', type: 'proved', unit: 2, nodes: ['a', 'b'], title: 'Gamma', why: 'Because.' }],
  },
  graph: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1 },
      { id: 'b', label: 'Beta', unit: 1, x: 1, y: 2 },
    ],
    edges: [{ from: 'a', to: 'b', unit: 1, label: 'uses' }],
  },
  cards: {
    cards: [
      {
        unit: 1,
        title: 'Alpha',
        cue: 'Cue?',
        body: 'Body',
        fields: [
          { name: 'Idea', value: 'one' },
          { name: 'Algorithm', value: 'two' },
          { name: 'Correctness', value: 'three' },
          { name: 'Time', value: 'four' },
        ],
      },
    ],
  },
  matrix: {
    rows: [{ id: 'r1', label: 'Alpha', unit: 1 }],
    cols: [{ id: 'c1', label: 'Beta' }],
    cells: [{ row: 'r1', col: 'c1', value: 'yes', note: 'Gamma' }],
  },
};

// Fixtures are mutated by path in these tests, so they are typed loosely on purpose.
// biome-ignore lint/suspicious/noExplicitAny: loose JSON for fixture mutation
type J = any;
const clone = (v: unknown): J => JSON.parse(JSON.stringify(v));
const bad = (kind: IndexKind, data: unknown) => {
  const r = parseIndexData(kind, data);
  if (r.ok) throw new Error('expected a failure');
  return r;
};
const messages = (kind: IndexKind, data: unknown) =>
  bad(kind, data).issues.map((i) => `${i.path}: ${i.message}`);

describe('parseIndexData', () => {
  it.each(Object.keys(fixtures) as IndexKind[])('accepts a valid %s index', (kind) => {
    expect(parseIndexData(kind, fixtures[kind]).ok).toBe(true);
  });

  it('rejects an unknown key with its path', () => {
    const d = clone(fixtures.cards);
    d.cards[0].lable = 'typo';
    const m = messages('cards', d);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatch(/^cards\[0\]: /);
    expect(m[0]).toContain('lable');
  });

  it('rejects an unknown top-level key', () => {
    expect(bad('matrix', { ...(fixtures.matrix as object), extra: 1 }).issues[0]?.path).toBe('data');
  });

  it('rejects dangling references', () => {
    const rel = clone(fixtures.relations);
    rel.relations[0].nodes[1] = 'q';
    expect(messages('relations', rel)).toEqual(['relations[0].nodes[1]: unknown node id "q"']);

    const g = clone(fixtures.graph);
    g.edges[0].from = 'x';
    g.edges[0].to = 'y';
    expect(messages('graph', g)).toEqual([
      'edges[0].from: unknown node id "x"',
      'edges[0].to: unknown node id "y"',
    ]);

    const m = clone(fixtures.matrix);
    m.cells[0].row = 'zz';
    m.cells[0].col = 'yy';
    expect(messages('matrix', m)).toEqual([
      'cells[0].row: unknown row id "zz"',
      'cells[0].col: unknown column id "yy"',
    ]);
  });

  it('rejects duplicate ids, units and cells', () => {
    const rel = clone(fixtures.relations);
    rel.nodes[1].id = 'a';
    rel.relations.push({ ...rel.relations[0] });
    const dm = messages('relations', rel);
    expect(dm).toContain('nodes[1].id: duplicate node id "a"');
    expect(dm).toContain('relations[1].id: duplicate relation id "r1"');

    const g = clone(fixtures.graph);
    g.nodes[1].id = 'a';
    expect(messages('graph', g)).toContain('nodes[1].id: duplicate node id "a"');

    const t = clone(fixtures.tree);
    t.units.push(clone(t.units[0]));
    expect(messages('tree', t)).toEqual(['units[1].unit: duplicate unit 1']);

    const m = clone(fixtures.matrix);
    m.cells.push(clone(m.cells[0]));
    m.rows.push({ id: 'r1', label: 'Beta', unit: 1 });
    expect(messages('matrix', m)).toContain('cells[1]: two cells for row "r1" and column "c1"');
    expect(messages('matrix', m)).toContain('rows[1].id: duplicate row id "r1"');
  });

  it('requires fileId for page, and both or neither of x and y', () => {
    const t = clone(fixtures.tree);
    t.units[0].sections[0].items[0].where = { kind: 'lecture', number: 1, page: 3 };
    expect(messages('tree', t)).toEqual(['units[0].sections[0].items[0].where.page: page needs fileId']);
    t.units[0].sections[0].items[0].where = { kind: 'recitation', number: 1, fileId: FILE, page: 3 };
    expect(parseIndexData('tree', t).ok).toBe(true);
    t.units[0].sections[0].items[0].where = { kind: 'lecture', number: 1, fileId: 'nope' };
    expect(bad('tree', t).issues[0]?.path).toBe('units[0].sections[0].items[0].where.fileId');

    const g = clone(fixtures.graph);
    g.nodes[0].x = 5;
    expect(messages('graph', g)).toEqual(['nodes[0].x: give both x and y, or neither']);
  });

  it('rejects a tree item type outside the enum', () => {
    const t = clone(fixtures.tree);
    t.units[0].sections[0].items[0].type = 'corollary';
    expect(bad('tree', t).issues[0]?.path).toBe('units[0].sections[0].items[0].type');
  });

  describe('caps', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, label: 'L', unit: 1 }));
    const cols = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, label: 'L' }));
    const card = { unit: 1, title: 'T', cue: 'c', body: 'b' };

    it.each([
      ['title length', (n: number) => ({ cards: [{ ...card, title: 'x'.repeat(n) }] }), 'cards', 200],
      ['cue length', (n: number) => ({ cards: [{ ...card, cue: 'x'.repeat(n) }] }), 'cards', 1000],
      ['body length', (n: number) => ({ cards: [{ ...card, body: 'x'.repeat(n) }] }), 'cards', 8000],
      ['card count', (n: number) => ({ cards: Array.from({ length: n }, () => card) }), 'cards', 500],
      [
        'fields count',
        (n: number) => ({
          cards: [{ ...card, fields: Array.from({ length: n }, () => ({ name: 'n', value: 'v' })) }],
        }),
        'cards',
        12,
      ],
      [
        'field name length',
        (n: number) => ({ cards: [{ ...card, fields: [{ name: 'x'.repeat(n), value: 'v' }] }] }),
        'cards',
        40,
      ],
      ['matrix rows', (n: number) => ({ rows: rows(n), cols: cols(1), cells: [] }), 'matrix', 200],
      ['matrix cols', (n: number) => ({ rows: rows(1), cols: cols(n), cells: [] }), 'matrix', 30],
      [
        'tree units',
        (n: number) => ({
          units: Array.from({ length: n }, (_, i) => ({ unit: i, title: 'T', sections: [] })),
        }),
        'tree',
        100,
      ],
      [
        'tree items per section',
        (n: number) => ({
          units: [
            {
              unit: 1,
              title: 'T',
              sections: [
                {
                  title: 'S',
                  items: Array.from({ length: n }, () => ({ type: 'note', title: 'T', body: 'b' })),
                },
              ],
            },
          ],
        }),
        'tree',
        100,
      ],
      [
        'graph nodes',
        (n: number) => ({
          nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, label: 'L', unit: 1 })),
          edges: [],
        }),
        'graph',
        300,
      ],
    ] as const)('%s: ok at the limit, rejected one over', (_name, make, kind, limit) => {
      expect(parseIndexData(kind, make(limit)).ok).toBe(true);
      expect(parseIndexData(kind, make(limit + 1)).ok).toBe(false);
    });

    it('caps the total number of tree items', () => {
      const section = {
        title: 'S',
        items: Array.from({ length: 100 }, () => ({ type: 'note', title: 'T', body: 'b' })),
      };
      const make = (sections: number) => ({
        units: Array.from({ length: 31 }, (_, i) => ({
          unit: i,
          title: 'T',
          sections: Array.from({ length: i === 30 ? sections : 40 }, () => section),
        })),
      });
      // 30 units * 40 sections * 100 items = 120000, far over the cap of 3000
      expect(messages('tree', make(1)).some((m) => m.includes('over the limit of 3000'))).toBe(true);
    });

    it('enforces the byte cap', () => {
      const big = (n: number) => ({
        cards: Array.from({ length: n }, () => ({ unit: 1, title: 'T', cue: 'c', body: 'x'.repeat(8000) })),
      });
      expect(parseIndexData('cards', big(100)).ok).toBe(true);
      const r = bad('cards', big(140));
      expect(r.issues).toEqual([
        {
          path: 'data',
          message: expect.stringMatching(/^data is 1\.\d MB of JSON, over the 1 MB limit for one index$/),
        },
      ]);
      expect(INDEX_MAX_BYTES).toBe(1024 * 1024);
    });
  });

  it('caps reported issues at 25 and counts the rest', () => {
    const d = { cards: Array.from({ length: 40 }, () => ({ unit: -1, title: 'T', cue: 'c', body: 'b' })) };
    const r = bad('cards', d);
    expect(r.issues).toHaveLength(25);
    expect(r.more).toBe(15);
    expect(r.issues[0]).toEqual({ path: 'cards[0].unit', message: expect.any(String) });
  });

  it('keeps card field order through a JSON round-trip', () => {
    const r = parseIndexData('cards', fixtures.cards);
    if (!r.ok) throw new Error('expected ok');
    const back = clone(r.data);
    expect(back.cards[0].fields.map((f: { name: string }) => f.name)).toEqual([
      'Idea',
      'Algorithm',
      'Correctness',
      'Time',
    ]);
  });
});

describe('INDEX_KEY_RE', () => {
  it.each(['a', '0', 'lecture-tree', 'a-b-2', 'x'.repeat(64)])('accepts %s', (k) => {
    expect(INDEX_KEY_RE.test(k)).toBe(true);
  });
  it.each(['', '-a', 'A', 'a b', 'a_b', 'a/b', 'x'.repeat(65), 'a\n'])('rejects %j', (k) => {
    expect(INDEX_KEY_RE.test(k)).toBe(false);
  });
});
