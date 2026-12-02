// Course indexes: structured, exam-shaped data (tree, relations, graph, cards, matrix) shown in a course's Indexes
// tab. Every kind has a strict schema; unknown keys are rejected so that typos are caught instead of silently
// dropped. Refinement messages are written to be read by a model that has to fix its input.
import { z } from 'zod';
import { SESSION_KINDS } from './entities';

export const INDEX_KINDS = ['tree', 'relations', 'graph', 'cards', 'matrix'] as const;
export type IndexKind = (typeof INDEX_KINDS)[number];
export const RELATION_TYPES = ['proved', 'open', 'conditional'] as const;
export const TREE_ITEM_TYPES = [
  'definition',
  'theorem',
  'lemma',
  'example',
  'technique',
  'algorithm',
  'note',
] as const;
/** Mirrors the `course_indexes_key_ck` CHECK. */
export const INDEX_KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** Domain cap on JSON.stringify(data), for every writer. A transport (such as MCP) may impose a lower one. */
export const INDEX_MAX_BYTES = 1024 * 1024;

const unit = z.number().int().min(0).max(999); // the lecture it was introduced in (same range as learnedThrough)
const id = z.string().trim().min(1).max(64);
const label = z.string().trim().min(1).max(120);
const title = z.string().trim().min(1).max(200);
const sub = z.string().trim().max(200);
const md = (max: number) => z.string().max(max); // Markdown + $math$, not trimmed (code blocks)
const coord = z.number().min(-100_000).max(100_000);
const size = z.number().positive().max(100_000);
const FILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where an entry was taught. Sessions are referenced by number. Existence is not checked at write time. */
export const indexWhereSchema = z
  .strictObject({
    kind: z.enum(SESSION_KINDS),
    number: unit,
    fileId: z.string().regex(FILE_ID, 'not a file id').optional(),
    page: z.number().int().min(1).max(10_000).optional(),
  })
  .refine((w) => w.page === undefined || w.fileId !== undefined, {
    message: 'page needs fileId',
    path: ['page'],
  });
const where = indexWhereSchema.optional();

type Dup = { path: (string | number)[]; message: string };
/** Reports each value of `values` that already appeared earlier in the list. */
function dups<T>(values: T[], what: string, at: (i: number) => (string | number)[]): Dup[] {
  const seen = new Set<T>();
  const out: Dup[] = [];
  values.forEach((v, i) => {
    if (seen.has(v)) out.push({ path: at(i), message: `duplicate ${what} ${JSON.stringify(v)}` });
    seen.add(v);
  });
  return out;
}

// tree
const treeItem = z.strictObject({ type: z.enum(TREE_ITEM_TYPES), title, body: md(8000), where });
const treeSection = z.strictObject({ title, items: z.array(treeItem).max(100) });
const treeUnit = z.strictObject({
  unit,
  title,
  sub: sub.optional(),
  sections: z.array(treeSection).max(40),
});
const TREE_MAX_ITEMS = 3000;
export const treeIndexSchema = z
  .strictObject({ units: z.array(treeUnit).min(1).max(100) })
  .superRefine((d, ctx) => {
    for (const x of dups(
      d.units.map((u) => u.unit),
      'unit',
      (i) => ['units', i, 'unit'],
    ))
      ctx.addIssue({ code: 'custom', ...x });
    const total = d.units.reduce((n, u) => n + u.sections.reduce((m, s) => m + s.items.length, 0), 0);
    if (total > TREE_MAX_ITEMS)
      ctx.addIssue({
        code: 'custom',
        path: ['units'],
        message: `${total} items in total, over the limit of ${TREE_MAX_ITEMS}`,
      });
  });

// relations
const relNode = z.strictObject({
  id,
  label,
  sub: sub.optional(),
  unit,
  x: coord,
  y: coord,
  w: size.optional(),
  h: size.optional(),
  body: md(8000).optional(),
  where,
});
const relation = z.strictObject({
  id,
  type: z.enum(RELATION_TYPES),
  unit,
  nodes: z.array(id).min(1).max(12),
  title,
  why: md(4000),
  where,
});
export const relationsIndexSchema = z
  .strictObject({
    nodes: z.array(relNode).min(1).max(300),
    relations: z.array(relation).max(1000),
  })
  .superRefine((d, ctx) => {
    for (const x of dups(
      d.nodes.map((n) => n.id),
      'node id',
      (i) => ['nodes', i, 'id'],
    ))
      ctx.addIssue({ code: 'custom', ...x });
    for (const x of dups(
      d.relations.map((r) => r.id),
      'relation id',
      (i) => ['relations', i, 'id'],
    ))
      ctx.addIssue({ code: 'custom', ...x });
    const ids = new Set(d.nodes.map((n) => n.id));
    d.relations.forEach((r, i) => {
      r.nodes.forEach((n, j) => {
        if (!ids.has(n))
          ctx.addIssue({
            code: 'custom',
            path: ['relations', i, 'nodes', j],
            message: `unknown node id ${JSON.stringify(n)}`,
          });
      });
    });
  });

// graph
const graphNode = z
  .strictObject({
    id,
    label,
    unit,
    x: coord.optional(),
    y: coord.optional(),
    body: md(8000).optional(),
    where,
  })
  .refine((n) => (n.x === undefined) === (n.y === undefined), {
    message: 'give both x and y, or neither',
    path: ['x'],
  });
const graphEdge = z.strictObject({
  from: id,
  to: id,
  unit,
  label,
  body: md(8000).optional(),
  where,
});
export const graphIndexSchema = z
  .strictObject({
    nodes: z.array(graphNode).min(1).max(300),
    edges: z.array(graphEdge).max(1000),
  })
  .superRefine((d, ctx) => {
    for (const x of dups(
      d.nodes.map((n) => n.id),
      'node id',
      (i) => ['nodes', i, 'id'],
    ))
      ctx.addIssue({ code: 'custom', ...x });
    const ids = new Set(d.nodes.map((n) => n.id));
    d.edges.forEach((e, i) => {
      for (const end of ['from', 'to'] as const)
        if (!ids.has(e[end]))
          ctx.addIssue({
            code: 'custom',
            path: ['edges', i, end],
            message: `unknown node id ${JSON.stringify(e[end])}`,
          });
    });
  });

// cards. `fields` is a list, not a record: jsonb does not keep object key order.
const cardField = z.strictObject({ name: z.string().trim().min(1).max(40), value: md(4000) });
const card = z.strictObject({
  unit,
  title,
  cue: md(1000),
  body: md(8000),
  fields: z.array(cardField).max(12).optional(),
  where,
});
export const cardsIndexSchema = z.strictObject({ cards: z.array(card).min(1).max(500) });

// matrix
const matrixRow = z.strictObject({ id, label, unit, where });
const matrixCol = z.strictObject({ id, label });
const matrixCell = z.strictObject({
  row: id,
  col: id,
  value: z.string().trim().max(200),
  note: md(2000).optional(),
});
export const matrixIndexSchema = z
  .strictObject({
    rows: z.array(matrixRow).min(1).max(200),
    cols: z.array(matrixCol).min(1).max(30),
    cells: z.array(matrixCell).max(6000),
  })
  .superRefine((d, ctx) => {
    for (const x of dups(
      d.rows.map((r) => r.id),
      'row id',
      (i) => ['rows', i, 'id'],
    ))
      ctx.addIssue({ code: 'custom', ...x });
    for (const x of dups(
      d.cols.map((c) => c.id),
      'column id',
      (i) => ['cols', i, 'id'],
    ))
      ctx.addIssue({ code: 'custom', ...x });
    const rows = new Set(d.rows.map((r) => r.id));
    const cols = new Set(d.cols.map((c) => c.id));
    const seen = new Set<string>();
    d.cells.forEach((c, i) => {
      if (!rows.has(c.row))
        ctx.addIssue({
          code: 'custom',
          path: ['cells', i, 'row'],
          message: `unknown row id ${JSON.stringify(c.row)}`,
        });
      if (!cols.has(c.col))
        ctx.addIssue({
          code: 'custom',
          path: ['cells', i, 'col'],
          message: `unknown column id ${JSON.stringify(c.col)}`,
        });
      const k = JSON.stringify([c.row, c.col]);
      if (seen.has(k))
        ctx.addIssue({
          code: 'custom',
          path: ['cells', i],
          message: `two cells for row ${JSON.stringify(c.row)} and column ${JSON.stringify(c.col)}`,
        });
      seen.add(k);
    });
  });

export const INDEX_SCHEMAS = {
  tree: treeIndexSchema,
  relations: relationsIndexSchema,
  graph: graphIndexSchema,
  cards: cardsIndexSchema,
  matrix: matrixIndexSchema,
} as const satisfies Record<IndexKind, z.ZodType>;
export type IndexDataOf<K extends IndexKind> = z.infer<(typeof INDEX_SCHEMAS)[K]>;
export type IndexData = IndexDataOf<IndexKind>;
export type TypedIndex = { [K in IndexKind]: { kind: K; data: IndexDataOf<K> } }[IndexKind];

export const indexKeySchema = z
  .string()
  .regex(INDEX_KEY_RE, 'lowercase letters, digits and dashes, 1-64, starting with a letter or digit');
export const indexTitleSchema = title;

/** One problem with the data; `path` looks like `relations[2].nodes[0]`. */
export interface IndexIssue {
  path: string;
  message: string;
}
const MAX_ISSUES = 25;

/** Formats a zod path as `relations[2].nodes[0]`; the empty path is `data`. */
export function formatIndexPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const p of path) {
    if (typeof p === 'number') out += `[${p}]`;
    else out += out ? `.${String(p)}` : String(p);
  }
  return out || 'data';
}

/** Parses data for its kind, then applies INDEX_MAX_BYTES. Issues are capped at 25, with a count of the rest. */
export function parseIndexData(
  kind: IndexKind,
  data: unknown,
): { ok: true; data: IndexData } | { ok: false; issues: IndexIssue[]; more: number } {
  const r = INDEX_SCHEMAS[kind].safeParse(data);
  if (!r.success) {
    const all = r.error.issues.map((i) => ({ path: formatIndexPath(i.path), message: i.message }));
    return { ok: false, issues: all.slice(0, MAX_ISSUES), more: Math.max(0, all.length - MAX_ISSUES) };
  }
  const bytes = new TextEncoder().encode(JSON.stringify(r.data)).length;
  if (bytes > INDEX_MAX_BYTES) {
    const mb = (bytes / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      issues: [
        {
          path: 'data',
          message: `data is ${mb} MB of JSON, over the ${INDEX_MAX_BYTES / (1024 * 1024)} MB limit for one index`,
        },
      ],
      more: 0,
    };
  }
  return { ok: true, data: r.data as IndexData };
}

/** The lecture the view shows through: the marker, narrowed (never widened) by a viewer choice. null = everything. */
export function shownThrough(marker: number | null, viewer?: number | null): number | null {
  if (viewer === undefined || viewer === null) return marker;
  if (marker === null) return viewer;
  return Math.min(marker, viewer);
}

/**
 * Drops entries whose `unit` is later than `through`. `hidden` counts top-level entries: tree units, relations
 * nodes and relations, graph nodes and edges, cards, matrix rows. A relation or edge is also dropped when any
 * node it names is hidden; a cell is dropped with its row; columns are never hidden. `through = null` returns
 * the index unchanged.
 */
export function gateIndex(index: TypedIndex, through: number | null): { index: TypedIndex; hidden: number } {
  if (through === null) return { index, hidden: 0 };
  const shown = (e: { unit: number }) => e.unit <= through;
  switch (index.kind) {
    case 'tree': {
      const units = index.data.units.filter(shown);
      return {
        index: { kind: 'tree', data: { ...index.data, units } },
        hidden: index.data.units.length - units.length,
      };
    }
    case 'relations': {
      const nodes = index.data.nodes.filter(shown);
      const ids = new Set(nodes.map((n) => n.id));
      const relations = index.data.relations.filter((r) => shown(r) && r.nodes.every((n) => ids.has(n)));
      return {
        index: { kind: 'relations', data: { nodes, relations } },
        hidden: index.data.nodes.length - nodes.length + (index.data.relations.length - relations.length),
      };
    }
    case 'graph': {
      const nodes = index.data.nodes.filter(shown);
      const ids = new Set(nodes.map((n) => n.id));
      const edges = index.data.edges.filter((e) => shown(e) && ids.has(e.from) && ids.has(e.to));
      return {
        index: { kind: 'graph', data: { nodes, edges } },
        hidden: index.data.nodes.length - nodes.length + (index.data.edges.length - edges.length),
      };
    }
    case 'cards': {
      const cards = index.data.cards.filter(shown);
      return {
        index: { kind: 'cards', data: { cards } },
        hidden: index.data.cards.length - cards.length,
      };
    }
    case 'matrix': {
      const rows = index.data.rows.filter(shown);
      const ids = new Set(rows.map((r) => r.id));
      const cells = index.data.cells.filter((c) => ids.has(c.row));
      return {
        index: { kind: 'matrix', data: { ...index.data, rows, cells } },
        hidden: index.data.rows.length - rows.length,
      };
    }
  }
}
