import { gateIndex, indexTitleSchema, parseIndexData, type TypedIndex } from '@quire/shared';
import { describe, expect, it } from 'vitest';
import {
  applyIndexEdit,
  CARD_FIELD_NAME_MAX,
  CARD_FIELD_VALUE_MAX,
  deleteImpact,
  type EditableEntry,
  editableEntry,
  INDEX_TITLE_MAX,
  type IndexEdit,
  indexEditSchema,
} from './index-edit';

const THROUGH = 2;
const item = (title: string) => ({ type: 'theorem' as const, title, body: `${title} body` });

const tree: TypedIndex = {
  kind: 'tree',
  data: {
    units: [
      {
        unit: 1,
        title: 'Unit One',
        sub: 'sub one',
        sections: [{ title: 'S', items: [item('One A'), item('One B')] }],
      },
      { unit: 2, title: 'Unit Two', sections: [{ title: 'S', items: [item('Two A')] }] },
      { unit: 3, title: 'Unit Three', sections: [{ title: 'S', items: [item('Three A')] }] },
    ],
  },
};
const relations: TypedIndex = {
  kind: 'relations',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1, x: 0, y: 0 },
      { id: 'b', label: 'Beta', unit: 2, x: 10, y: 0, sub: 'beta sub', body: 'beta body' },
      { id: 'c', label: 'Gamma', unit: 3, x: 20, y: 0 },
      { id: 'd', label: 'Delta', unit: 1, x: 30, y: 0 },
    ],
    relations: [
      { id: 'r1', type: 'proved', unit: 2, nodes: ['a', 'b'], title: 'A to B', why: 'because' },
      { id: 'r2', type: 'open', unit: 3, nodes: ['a', 'c'], title: 'A to C', why: 'later' },
      { id: 'r4', type: 'conditional', unit: 1, nodes: ['d'], title: 'D alone', why: 'only d' },
    ],
  },
};
const graph: TypedIndex = {
  kind: 'graph',
  data: {
    nodes: [
      { id: 'a', label: 'Alpha', unit: 1 },
      { id: 'b', label: 'Beta', unit: 2, body: 'beta body', x: 5, y: 6 },
      { id: 'c', label: 'Gamma', unit: 3 },
      { id: 'd', label: 'Delta', unit: 1 },
    ],
    edges: [
      { from: 'a', to: 'b', unit: 2, label: 'first' },
      { from: 'a', to: 'b', unit: 2, label: 'second', body: 'second body' },
      { from: 'a', to: 'c', unit: 3, label: 'hidden edge' },
      { from: 'd', to: 'b', unit: 1, label: 'd to b' },
    ],
  },
};
const cards: TypedIndex = {
  kind: 'cards',
  data: {
    cards: [
      {
        unit: 1,
        title: 'Card A',
        cue: 'qa',
        body: 'aa',
        fields: [
          { name: 'F1', value: 'v1' },
          { name: 'F2', value: 'v2' },
        ],
      },
      { unit: 1, title: 'Card B', cue: 'qb', body: 'ab' },
      { unit: 2, title: 'Card C', cue: 'qc', body: 'ac' },
      { unit: 3, title: 'Card D', cue: 'qd', body: 'ad' },
      { unit: 3, title: 'Card E', cue: 'qe', body: 'ae' },
    ],
  },
};
const matrix: TypedIndex = {
  kind: 'matrix',
  data: {
    rows: [
      { id: 'r1', label: 'Row 1', unit: 1 },
      { id: 'r2', label: 'Row 2', unit: 2 },
      { id: 'r3', label: 'Row 3', unit: 3 },
    ],
    cols: [
      { id: 'c1', label: 'Col 1' },
      { id: 'c2', label: 'Col 2' },
    ],
    cells: [
      { row: 'r1', col: 'c1', value: 'x11', note: 'note 11' },
      { row: 'r2', col: 'c1', value: 'x21' },
      { row: 'r3', col: 'c1', value: 'x31' },
      { row: 'r3', col: 'c2', value: 'x32' },
    ],
  },
};

const row = (idx: TypedIndex, over: { draft?: boolean; revision?: number } = {}) =>
  ({ ...structuredClone(idx), title: 'Index title', draft: false, revision: 3, ...over }) as Parameters<
    typeof applyIndexEdit
  >[0];
const gated = (idx: TypedIndex) => gateIndex(idx, THROUGH).index;
const entryOf = (idx: TypedIndex, key: string): EditableEntry => {
  const e = editableEntry(gated(idx), key);
  if (!e) throw new Error(`no entry ${key}`);
  return e;
};
const upd = (idx: TypedIndex, key: string, values: Record<string, unknown>): IndexEdit => ({
  op: 'update',
  key,
  base: entryOf(idx, key).values,
  values,
});
const del = (idx: TypedIndex, key: string): IndexEdit => ({
  op: 'delete',
  key,
  base: entryOf(idx, key).values as Record<string, unknown>,
});
const run = (idx: TypedIndex, edit: IndexEdit, over: { draft?: boolean; revision?: number } = {}) =>
  applyIndexEdit(row(idx, over), edit, over.revision ?? 3, THROUGH);
function ok(r: ReturnType<typeof applyIndexEdit>) {
  if (!r.ok) throw new Error(`refused: ${JSON.stringify(r.refusal)}`);
  return r;
}
const after = (idx: TypedIndex, edit: IndexEdit) =>
  ({ kind: idx.kind, data: ok(run(idx, edit)).data }) as TypedIndex;

/** JSON of every top-level entry the gate hides (plus matrix cells of hidden rows). */
function hiddenJson(idx: TypedIndex): string[] {
  const all = flat(idx);
  const shown = new Set(flat(gated(idx)));
  return all.filter((x) => !shown.has(x));
}
function flat(idx: TypedIndex): string[] {
  const j = (xs: unknown[]) => xs.map((x) => JSON.stringify(x));
  switch (idx.kind) {
    case 'tree':
      return j(idx.data.units);
    case 'relations':
      return j([...idx.data.nodes, ...idx.data.relations]);
    case 'graph':
      return j([...idx.data.nodes, ...idx.data.edges]);
    case 'cards':
      return j(idx.data.cards);
    case 'matrix':
      return j([...idx.data.rows, ...idx.data.cells]);
  }
}

// biome-ignore lint/suspicious/noExplicitAny: the checks read loosely typed result data
type Loose = any;

interface Case {
  name: string;
  idx: TypedIndex;
  key: string;
  values: Record<string, unknown>;
  check: (d: Loose) => void;
  del?: (d: Loose) => void;
}

const CASES: Case[] = [
  {
    name: 'tree unit',
    idx: tree,
    key: 'u:2',
    values: { title: 'New two', sub: 'new sub' },
    check: (d) => expect(d.units[1]).toMatchObject({ title: 'New two', sub: 'new sub' }),
    del: (d) => expect(d.units.map((u: { unit: number }) => u.unit)).toEqual([1, 3]),
  },
  {
    name: 'tree item',
    idx: tree,
    key: 't:1:0:1',
    values: { title: 'One B2', type: 'lemma', body: 'new', where: { kind: 'lecture', number: 1 } },
    check: (d) =>
      expect(d.units[0].sections[0].items[1]).toMatchObject({
        title: 'One B2',
        type: 'lemma',
        where: { kind: 'lecture', number: 1 },
      }),
    del: (d) => expect(d.units[0].sections[0].items).toHaveLength(1),
  },
  {
    name: 'relation node',
    idx: relations,
    key: 'n:b',
    values: { label: 'Beta2', sub: '', unit: 1, body: '' },
    check: (d) => {
      expect(d.nodes[1]).toMatchObject({ label: 'Beta2', unit: 1, x: 10 });
      expect('sub' in d.nodes[1]).toBe(false);
      expect('body' in d.nodes[1]).toBe(false);
    },
  },
  {
    name: 'relation',
    idx: relations,
    key: 'r:r1',
    values: { title: 'A to B 2', type: 'open', why: 'why', unit: 1 },
    check: (d) =>
      expect(d.relations[0]).toMatchObject({ title: 'A to B 2', type: 'open', nodes: ['a', 'b'] }),
    del: (d) => expect(d.relations.map((r: { id: string }) => r.id)).toEqual(['r2', 'r4']),
  },
  {
    name: 'graph node',
    idx: graph,
    key: 'g:b',
    values: { label: 'Beta2', body: 'new body', unit: 1 },
    check: (d) => expect(d.nodes[1]).toMatchObject({ label: 'Beta2', body: 'new body', x: 5, y: 6 }),
  },
  {
    name: 'graph edge',
    idx: graph,
    key: `e:${JSON.stringify(['a', 'b', 2, 1])}`,
    values: { label: 'second2', body: '', unit: 2 },
    check: (d) => {
      expect(d.edges[1].label).toBe('second2');
      expect('body' in d.edges[1]).toBe(false);
    },
    del: (d) =>
      expect(d.edges.map((e: { label: string }) => e.label)).toEqual(['first', 'hidden edge', 'd to b']),
  },
  {
    name: 'card',
    idx: cards,
    key: 'c:1:0',
    values: {
      title: 'Card A2',
      cue: 'q2',
      body: 'b2',
      fields: [
        { name: 'F2', value: 'v2' },
        { name: 'F1', value: 'v1' },
        { name: 'F3', value: 'v3' },
      ],
    },
    check: (d) => expect(d.cards[0].fields.map((f: { name: string }) => f.name)).toEqual(['F2', 'F1', 'F3']),
    del: (d) =>
      expect(d.cards.map((c: { title: string }) => c.title)).toEqual([
        'Card B',
        'Card C',
        'Card D',
        'Card E',
      ]),
  },
  {
    name: 'matrix row',
    idx: matrix,
    key: 'm:r2',
    values: { label: 'Row 2b', unit: 1 },
    check: (d) => expect(d.rows[1]).toMatchObject({ label: 'Row 2b', unit: 1 }),
    del: (d) => {
      expect(d.rows.map((r: { id: string }) => r.id)).toEqual(['r1', 'r3']);
      expect(d.cells.some((c: { row: string }) => c.row === 'r2')).toBe(false);
    },
  },
  {
    name: 'matrix column',
    idx: matrix,
    key: 'k:c2',
    values: { label: 'Col 2b' },
    check: (d) => expect(d.cols[1].label).toBe('Col 2b'),
  },
  {
    name: 'matrix cell',
    idx: matrix,
    key: `x:${JSON.stringify(['r1', 'c1'])}`,
    values: { value: 'new', note: '' },
    check: (d) => {
      expect(d.cells[0].value).toBe('new');
      expect('note' in d.cells[0]).toBe(false);
    },
    del: (d) => expect(d.cells).toHaveLength(3),
  },
];

describe('applyIndexEdit', () => {
  for (const c of CASES) {
    it(`updates a ${c.name} and the result is valid`, () => {
      const r = ok(run(c.idx, upd(c.idx, c.key, c.values)));
      expect(r.entryPath).toMatch(/\w/);
      c.check(r.data as { [k: string]: unknown });
      expect(parseIndexData(c.idx.kind, r.data).ok).toBe(true);
    });
    it(`keeps every hidden entry byte for byte after updating a ${c.name}`, () => {
      const out = after(c.idx, upd(c.idx, c.key, c.values));
      const outJson = new Set(flat(out));
      for (const h of hiddenJson(c.idx)) expect(outJson.has(h)).toBe(true);
    });
    if (c.del) {
      it(`deletes a ${c.name}, keeps hidden entries and stays valid`, () => {
        const r = ok(run(c.idx, del(c.idx, c.key)));
        c.del?.(r.data);
        expect(r.entryPath).toBeNull();
        expect(parseIndexData(c.idx.kind, r.data).ok).toBe(true);
        const outJson = new Set(flat({ kind: c.idx.kind, data: r.data } as TypedIndex));
        for (const h of hiddenJson(c.idx)) expect(outJson.has(h)).toBe(true);
      });
    }
  }

  it('changes the title and leaves the data alone', () => {
    const r = ok(run(tree, { op: 'title', base: 'Index title', title: 'Renamed' }));
    expect(r.title).toBe('Renamed');
    expect(r.data).toEqual(tree.data);
  });

  it('refuses a title edit whose base differs, with the current title', () => {
    const r = run(tree, { op: 'title', base: 'Old', title: 'Renamed' });
    expect(r).toEqual({ ok: false, refusal: { reason: 'entry-changed', current: { title: 'Index title' } } });
  });

  it('refuses a base mismatch with entry-changed and the current values', () => {
    const e = upd(cards, 'c:1:1', { title: 'X' });
    if (e.op !== 'update') throw new Error('shape');
    const r = run(cards, { ...e, base: { ...e.base, title: 'Old title' } });
    expect(r).toEqual({
      ok: false,
      refusal: { reason: 'entry-changed', current: entryOf(cards, 'c:1:1').values },
    });
  });

  it('gives entry-gone for a hidden key, a forged key and a missing key, all the same', () => {
    const base = entryOf(cards, 'c:1:0').values;
    const attempts = [
      'c:3:0',
      'c:9:9',
      'u:3',
      'c:1:7',
      'x:not-json',
      '',
      'k:zzz',
      'e:[]',
      `x:${JSON.stringify(['r3', 'c1'])}`,
    ];
    for (const key of attempts) {
      const a = run(cards, { op: 'update', key, base, values: { title: 'X' } });
      expect(a).toEqual({ ok: false, refusal: { reason: 'entry-gone' } });
    }
    // Hidden entries of the other kinds: the same answer, no values leaked.
    const hiddenKeys: Array<[TypedIndex, string]> = [
      [tree, 'u:3'],
      [tree, 't:3:0:0'],
      [relations, 'n:c'],
      [relations, 'r:r2'],
      [graph, 'g:c'],
      [graph, `e:${JSON.stringify(['a', 'c', 3, 0])}`],
      [matrix, 'm:r3'],
      [matrix, `x:${JSON.stringify(['r3', 'c1'])}`],
      [matrix, `x:${JSON.stringify(['r3', 'c2'])}`],
    ];
    for (const [idx, key] of hiddenKeys) {
      for (const edit of [
        { op: 'update', key, base: null, values: { value: 'X' } },
        { op: 'update', key, base: { title: 'guess' }, values: { title: 'X' } },
        { op: 'delete', key, base: { title: 'guess' } },
      ] as IndexEdit[])
        expect(run(idx, edit)).toEqual({ ok: false, refusal: { reason: 'entry-gone' } });
    }
  });

  it('gives stale for a draft with an old revision, but applies on an accepted index with the same base', () => {
    const e = upd(cards, 'c:1:1', { title: 'Card B2' });
    expect(applyIndexEdit(row(cards, { draft: true, revision: 4 }), e, 3, THROUGH)).toEqual({
      ok: false,
      refusal: { reason: 'stale' },
    });
    expect(applyIndexEdit(row(cards, { draft: true, revision: 3 }), e, 3, THROUGH).ok).toBe(true);
    expect(applyIndexEdit(row(cards, { draft: false, revision: 9 }), e, 3, THROUGH).ok).toBe(true);
    // The stale check also guards title edits.
    expect(
      applyIndexEdit(
        row(cards, { draft: true, revision: 4 }),
        { op: 'title', base: 'Index title', title: 'N' },
        3,
        THROUGH,
      ),
    ).toEqual({ ok: false, refusal: { reason: 'stale' } });
  });

  it('cascades a node delete to visible relations and edges', () => {
    const r = ok(run(relations, del(relations, 'n:d')));
    const d = r.data as { nodes: { id: string }[]; relations: { id: string }[] };
    expect(d.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c']);
    expect(d.relations.map((x) => x.id)).toEqual(['r1', 'r2']);
    const g = ok(run(graph, del(graph, 'g:d')));
    expect((g.data as { edges: { label: string }[] }).edges.map((e) => e.label)).toEqual([
      'first',
      'second',
      'hidden edge',
    ]);
    const b = ok(run(graph, del(graph, 'g:b')));
    expect((b.data as { edges: { label: string }[] }).edges.map((e) => e.label)).toEqual(['hidden edge']);
  });

  it('refuses a node delete that hidden entries still reference, with in-use and a count', () => {
    expect(run(relations, del(relations, 'n:a'))).toEqual({
      ok: false,
      refusal: { reason: 'in-use', hidden: 1 },
    });
    expect(run(graph, del(graph, 'g:a'))).toEqual({ ok: false, refusal: { reason: 'in-use', hidden: 1 } });
  });

  it('creates a matrix cell from a null base, and refuses it when the cell now exists', () => {
    const key = `x:${JSON.stringify(['r2', 'c2'])}`;
    const r = ok(run(matrix, { op: 'update', key, base: null, values: { value: 'made', note: 'n' } }));
    const d = r.data as { cells: { row: string; col: string; value: string; note?: string }[] };
    expect(d.cells.at(-1)).toEqual({ row: 'r2', col: 'c2', value: 'made', note: 'n' });
    expect(r.entryPath).toBe('cells[4]');
    expect(parseIndexData('matrix', r.data).ok).toBe(true);
    const exists = `x:${JSON.stringify(['r1', 'c1'])}`;
    expect(run(matrix, { op: 'update', key: exists, base: null, values: { value: 'z' } })).toMatchObject({
      ok: false,
      refusal: { reason: 'entry-changed' },
    });
    // base given but the cell does not exist: it was deleted elsewhere.
    expect(
      run(matrix, { op: 'update', key, base: { value: 'v', note: '' }, values: { value: 'z' } }),
    ).toEqual({
      ok: false,
      refusal: { reason: 'entry-gone' },
    });
  });

  it('preserves the order of card fields exactly as sent', () => {
    const e = upd(cards, 'c:1:0', {
      fields: [
        { name: 'F2', value: 'v2' },
        { name: 'F1', value: 'v1' },
      ],
    });
    const d = ok(run(cards, e)).data as { cards: { fields: { name: string }[] }[] };
    expect(d.cards[0]?.fields.map((f) => f.name)).toEqual(['F2', 'F1']);
  });

  it('flags hiddenAfter for a unit past the marker, and only then', () => {
    expect(ok(run(cards, upd(cards, 'c:1:0', { unit: 5 }))).hiddenAfter).toBe(true);
    expect(ok(run(cards, upd(cards, 'c:1:0', { unit: 2 }))).hiddenAfter).toBe(false);
    expect(ok(run(graph, upd(graph, 'g:a', { unit: 3 }))).hiddenAfter).toBe(true);
    expect(ok(run(relations, upd(relations, 'r:r1', { unit: 3 }))).hiddenAfter).toBe(true);
    expect(ok(run(relations, upd(relations, 'r:r1', { title: 'Same unit' }))).hiddenAfter).toBe(false);
    expect(ok(run(matrix, upd(matrix, 'm:r1', { unit: 4 }))).hiddenAfter).toBe(true);
    expect(applyIndexEdit(row(cards), upd(cards, 'c:1:0', { unit: 5 }), 3, null)).toMatchObject({
      hiddenAfter: false,
    });
  });

  it('refuses unknown field names, including ones that would touch ids or coordinates', () => {
    for (const name of ['x', 'id', '__proto__', 'nodes', 'row']) {
      const values = JSON.parse(`{"${name}": 1}`);
      expect(run(relations, upd(relations, 'n:a', values))).toEqual({
        ok: false,
        refusal: { reason: 'unknown-field', name },
      });
    }
  });

  it('never mutates its input', () => {
    for (const c of CASES) {
      const r = row(c.idx);
      const snapshot = structuredClone(r);
      applyIndexEdit(r, upd(c.idx, c.key, c.values), 3, THROUGH);
      if (c.del) applyIndexEdit(r, del(c.idx, c.key), 3, THROUGH);
      expect(r).toEqual(snapshot);
    }
  });

  it('keeps hidden entries when nothing else changes (identical values give identical data)', () => {
    const e = upd(cards, 'c:1:0', entryOf(cards, 'c:1:0').values as Record<string, unknown>);
    expect(ok(run(cards, e)).data).toEqual(cards.kind === 'cards' ? cards.data : null);
  });
});

describe('descriptor caps match the shared schema', () => {
  const samples: Array<[string, TypedIndex, string]> = [
    ['tree-unit', tree, 'u:1'],
    ['tree-item', tree, 't:1:0:0'],
    ['rel-node', relations, 'n:b'],
    ['relation', relations, 'r:r1'],
    ['graph-node', graph, 'g:b'],
    ['graph-edge', graph, `e:${JSON.stringify(['a', 'b', 2, 0])}`],
    ['card', cards, 'c:1:0'],
    ['row', matrix, 'm:r1'],
    ['col', matrix, 'k:c1'],
    ['cell', matrix, `x:${JSON.stringify(['r1', 'c1'])}`],
  ];
  for (const [target, idx, key] of samples) {
    const e = entryOf(idx, key);
    expect(e.target).toBe(target);
    for (const f of e.fields.filter(
      (x) => x.max !== undefined && (x.kind === 'text' || x.kind === 'markdown'),
    )) {
      it(`${target}.${f.name}: max passes and max + 1 fails`, () => {
        const max = f.max as number;
        const pass = ok(run(idx, upd(idx, key, { [f.name]: 'a'.repeat(max) })));
        expect(parseIndexData(idx.kind, pass.data).ok).toBe(true);
        const fail = ok(run(idx, upd(idx, key, { [f.name]: 'a'.repeat(max + 1) })));
        expect(parseIndexData(idx.kind, fail.data).ok).toBe(false);
      });
    }
    const unit = e.fields.find((x) => x.kind === 'unit');
    if (unit)
      it(`${target}.unit: ${unit.max} passes and ${(unit.max as number) + 1} fails`, () => {
        expect(parseIndexData(idx.kind, ok(run(idx, upd(idx, key, { unit: unit.max }))).data).ok).toBe(true);
        expect(
          parseIndexData(idx.kind, ok(run(idx, upd(idx, key, { unit: (unit.max as number) + 1 }))).data).ok,
        ).toBe(false);
      });
  }

  it('card field list and its parts, and the index title', () => {
    const f = (n: number, name = 'N', value = 'v') => Array.from({ length: n }, () => ({ name, value }));
    const at = (fields: unknown) =>
      parseIndexData('cards', ok(run(cards, upd(cards, 'c:1:1', { fields }))).data).ok;
    expect(at(f(12))).toBe(true);
    expect(at(f(13))).toBe(false);
    expect(at(f(1, 'a'.repeat(CARD_FIELD_NAME_MAX)))).toBe(true);
    expect(at(f(1, 'a'.repeat(CARD_FIELD_NAME_MAX + 1)))).toBe(false);
    expect(at(f(1, 'N', 'a'.repeat(CARD_FIELD_VALUE_MAX)))).toBe(true);
    expect(at(f(1, 'N', 'a'.repeat(CARD_FIELD_VALUE_MAX + 1)))).toBe(false);
    expect(indexTitleSchema.safeParse('a'.repeat(INDEX_TITLE_MAX)).success).toBe(true);
    expect(indexTitleSchema.safeParse('a'.repeat(INDEX_TITLE_MAX + 1)).success).toBe(false);
  });
});

describe('editableEntry and deleteImpact', () => {
  it('projects editable fields only, with absent optionals normalised', () => {
    expect(entryOf(relations, 'n:a')).toMatchObject({
      target: 'rel-node',
      values: { label: 'Alpha', sub: '', unit: 1, body: '', where: null },
      deletable: true,
    });
    expect(entryOf(matrix, 'k:c1').deletable).toBe(false);
    expect(editableEntry(matrix, `x:${JSON.stringify(['r2', 'c2'])}`)).toMatchObject({
      target: 'cell',
      values: null,
      deletable: false,
    });
    expect(editableEntry(gated(cards), 'c:3:0')).toBeNull();
  });

  it('counts the visible cascade', () => {
    expect(deleteImpact(gated(relations), 'n:a')).toEqual({ relations: 1, edges: 0, cells: 0 });
    expect(deleteImpact(gated(graph), 'g:b')).toEqual({ relations: 0, edges: 3, cells: 0 });
    expect(deleteImpact(gated(matrix), 'm:r1')).toEqual({ relations: 0, edges: 0, cells: 1 });
    expect(deleteImpact(gated(cards), 'c:1:0')).toEqual({ relations: 0, edges: 0, cells: 0 });
    expect(deleteImpact(gated(cards), 'c:3:0')).toEqual({ relations: 0, edges: 0, cells: 0 });
  });
});

describe('indexEditSchema', () => {
  it('accepts the three shapes and rejects extras, bad ops and oversize patches', () => {
    expect(indexEditSchema.safeParse({ op: 'title', base: 'a', title: 'b' }).success).toBe(true);
    expect(
      indexEditSchema.safeParse({ op: 'update', key: 'c:1:0', base: null, values: { a: 1 } }).success,
    ).toBe(true);
    expect(indexEditSchema.safeParse({ op: 'delete', key: 'c:1:0', base: { a: 1 } }).success).toBe(true);
    expect(indexEditSchema.safeParse({ op: 'delete', key: 'c:1:0', base: null }).success).toBe(false);
    expect(indexEditSchema.safeParse({ op: 'nope' }).success).toBe(false);
    expect(indexEditSchema.safeParse({ op: 'title', base: 'a', title: 'b', extra: 1 }).success).toBe(false);
    const big = { op: 'update', key: 'c:1:0', base: null, values: { body: 'x'.repeat(70 * 1024) } };
    expect(indexEditSchema.safeParse(big).success).toBe(false);
  });
});
