// Pure, client-safe rules for correcting one entry of a course index in place. The editor reads the field
// descriptors and the editable projection of an entry; the server applies a per-entry patch to the FULL, ungated
// data under the row lock (see `editCourseIndex`), so entries the learned-through marker hides are carried over
// untouched. Nothing here reads the database or imports Next.
import { gateIndex, RELATION_TYPES, TREE_ITEM_TYPES, type TypedIndex } from '@quire/shared';
import { z } from 'zod';
import type { CourseIndex } from '@/core/indexes/store';
import { cardKey, edgeKey } from '@/lib/index-entries';

export type FieldKind = 'text' | 'markdown' | 'unit' | 'select' | 'where' | 'fields';
export interface FieldSpec {
  name: string;
  label: string;
  kind: FieldKind;
  /** Mirrors the shared schema's cap, so the editor can stop typing at the limit. */
  max?: number;
  required?: boolean;
  options?: readonly string[];
}
/** The editable projection of an entry: only the fields in its descriptors, with absent optionals normalised. */
export type EntryValues = Record<string, unknown>;
export interface EditableEntry {
  target: string;
  heading: string;
  fields: FieldSpec[];
  /** null for a matrix cell that does not exist yet (saving it creates the cell). */
  values: EntryValues | null;
  deletable: boolean;
}

export type IndexEdit =
  | { op: 'update'; key: string; base: EntryValues | null; values: EntryValues }
  | { op: 'delete'; key: string; base: EntryValues }
  | { op: 'title'; base: string; title: string };

export type EditRefusal =
  | { reason: 'stale' }
  | { reason: 'entry-gone' }
  | { reason: 'entry-changed'; current: EntryValues | null }
  | { reason: 'in-use'; hidden: number }
  | { reason: 'unknown-field'; name: string };

// ---------------------------------------------------------------------------------------------------------------
// Descriptors. `max` values mirror packages/shared/src/indexes.ts; a unit test ties them to the schema.

const text = (name: string, label: string, max: number, required = false): FieldSpec => ({
  name,
  label,
  kind: 'text',
  max,
  required,
});
const markdown = (name: string, label: string, max: number): FieldSpec => ({
  name,
  label,
  kind: 'markdown',
  max,
});
const unitField: FieldSpec = { name: 'unit', label: 'Lecture', kind: 'unit', max: 999, required: true };
const whereField: FieldSpec = { name: 'where', label: 'Where it was taught', kind: 'where' };
const select = (name: string, label: string, options: readonly string[]): FieldSpec => ({
  name,
  label,
  kind: 'select',
  options,
  required: true,
});

type TargetKind =
  | 'tree-unit'
  | 'tree-item'
  | 'rel-node'
  | 'relation'
  | 'graph-node'
  | 'graph-edge'
  | 'card'
  | 'row'
  | 'col'
  | 'cell';

interface TargetInfo {
  heading: string;
  fields: FieldSpec[];
  /** Optional string fields: an empty string (or null) removes the key instead of storing "". */
  optionalText: readonly string[];
}

const TARGETS: Record<TargetKind, TargetInfo> = {
  'tree-unit': {
    heading: 'Unit',
    fields: [text('title', 'Title', 200, true), text('sub', 'Subtitle', 200)],
    optionalText: ['sub'],
  },
  'tree-item': {
    heading: 'Item',
    fields: [
      select('type', 'Type', TREE_ITEM_TYPES),
      text('title', 'Title', 200, true),
      markdown('body', 'Body', 8000),
      whereField,
    ],
    optionalText: [],
  },
  'rel-node': {
    heading: 'Node',
    fields: [
      text('label', 'Label', 120, true),
      text('sub', 'Subtitle', 200),
      unitField,
      markdown('body', 'Body', 8000),
      whereField,
    ],
    optionalText: ['sub', 'body'],
  },
  relation: {
    heading: 'Relation',
    fields: [
      select('type', 'Status', RELATION_TYPES),
      text('title', 'Title', 200, true),
      markdown('why', 'Why', 4000),
      unitField,
      whereField,
    ],
    optionalText: [],
  },
  'graph-node': {
    heading: 'Node',
    fields: [text('label', 'Label', 120, true), unitField, markdown('body', 'Body', 8000), whereField],
    optionalText: ['body'],
  },
  'graph-edge': {
    heading: 'Edge',
    fields: [text('label', 'Label', 120, true), markdown('body', 'Body', 8000), unitField, whereField],
    optionalText: ['body'],
  },
  card: {
    heading: 'Card',
    fields: [
      unitField,
      text('title', 'Title', 200, true),
      markdown('cue', 'Cue', 1000),
      markdown('body', 'Body', 8000),
      { name: 'fields', label: 'Fields', kind: 'fields', max: 12 },
      whereField,
    ],
    optionalText: [],
  },
  row: {
    heading: 'Row',
    fields: [text('label', 'Label', 120, true), unitField, whereField],
    optionalText: [],
  },
  col: { heading: 'Column', fields: [text('label', 'Label', 120, true)], optionalText: [] },
  cell: {
    heading: 'Cell',
    fields: [text('value', 'Value', 200), markdown('note', 'Note', 2000)],
    optionalText: ['note'],
  },
};

/** Per-field caps of a card field row, as in the shared schema. */
export const CARD_FIELD_NAME_MAX = 40;
export const CARD_FIELD_VALUE_MAX = 4000;
/** The index title cap, as in the shared schema. */
export const INDEX_TITLE_MAX = 200;

// ---------------------------------------------------------------------------------------------------------------
// Locating an entry by key. The same function runs on the gated copy (is the key visible?) and on the full clone
// (where is it, so it can be changed?).

type Obj = Record<string, unknown>;
const asObj = (x: unknown): Obj => x as Obj;

interface Located {
  target: TargetKind;
  /** The entry object, or null for a matrix cell that does not exist yet. */
  entry: Obj | null;
  /** Path of the entry in the full data (`cards[37]`); for a missing cell, where it will be appended. */
  path: string;
  /** Removes the entry from the array it lives in (the caller handles cascades). */
  remove: () => void;
  /** Matrix cell create: appends the cell and returns its object. */
  create?: (value: Obj) => Obj;
}

/** Structural equality for JSON values (client-safe: no node:util). Key order does not matter. */
function isDeepStrictEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => k in b && isDeepStrictEqual((a as Obj)[k], (b as Obj)[k]));
}

const INT = /^\d+$/;

function parseCellKey(key: string): [string, string] | null {
  if (!key.startsWith('x:')) return null;
  try {
    const v: unknown = JSON.parse(key.slice(2));
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string')
      return [v[0], v[1]];
  } catch {
    // forged or malformed: not found
  }
  return null;
}

function locate(index: TypedIndex, key: string): Located | null {
  switch (index.kind) {
    case 'tree': {
      const units = index.data.units;
      if (key.startsWith('u:')) {
        const n = key.slice(2);
        if (!INT.test(n)) return null;
        const ui = units.findIndex((u) => u.unit === Number(n));
        const u = units[ui];
        if (!u) return null;
        return {
          target: 'tree-unit',
          entry: asObj(u),
          path: `units[${ui}]`,
          remove: () => void units.splice(ui, 1),
        };
      }
      const m = /^t:(\d+):(\d+):(\d+)$/.exec(key);
      if (!m) return null;
      const ui = units.findIndex((u) => u.unit === Number(m[1]));
      const items = units[ui]?.sections[Number(m[2])]?.items;
      const item = items?.[Number(m[3])];
      if (!items || !item) return null;
      return {
        target: 'tree-item',
        entry: asObj(item),
        path: `units[${ui}].sections[${Number(m[2])}].items[${Number(m[3])}]`,
        remove: () => void items.splice(Number(m[3]), 1),
      };
    }
    case 'relations': {
      const { nodes, relations } = index.data;
      if (key.startsWith('n:')) {
        const i = nodes.findIndex((n) => n.id === key.slice(2));
        const n = nodes[i];
        if (!n) return null;
        return {
          target: 'rel-node',
          entry: asObj(n),
          path: `nodes[${i}]`,
          remove: () => void nodes.splice(i, 1),
        };
      }
      if (key.startsWith('r:')) {
        const i = relations.findIndex((r) => r.id === key.slice(2));
        const r = relations[i];
        if (!r) return null;
        return {
          target: 'relation',
          entry: asObj(r),
          path: `relations[${i}]`,
          remove: () => void relations.splice(i, 1),
        };
      }
      return null;
    }
    case 'graph': {
      const { nodes, edges } = index.data;
      if (key.startsWith('g:')) {
        const i = nodes.findIndex((n) => n.id === key.slice(2));
        const n = nodes[i];
        if (!n) return null;
        return {
          target: 'graph-node',
          entry: asObj(n),
          path: `nodes[${i}]`,
          remove: () => void nodes.splice(i, 1),
        };
      }
      if (key.startsWith('e:')) {
        const seen = new Map<string, number>();
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i];
          if (!e) continue;
          const group = JSON.stringify([e.from, e.to, e.unit]);
          const nth = seen.get(group) ?? 0;
          seen.set(group, nth + 1);
          if (edgeKey(e.from, e.to, e.unit, nth) === key)
            return {
              target: 'graph-edge',
              entry: asObj(e),
              path: `edges[${i}]`,
              remove: () => void edges.splice(i, 1),
            };
        }
      }
      return null;
    }
    case 'cards': {
      if (!key.startsWith('c:')) return null;
      const { cards } = index.data;
      const seen = new Map<number, number>();
      for (let i = 0; i < cards.length; i++) {
        const c = cards[i];
        if (!c) continue;
        const nth = seen.get(c.unit) ?? 0;
        seen.set(c.unit, nth + 1);
        if (cardKey(c.unit, nth) === key)
          return {
            target: 'card',
            entry: asObj(c),
            path: `cards[${i}]`,
            remove: () => void cards.splice(i, 1),
          };
      }
      return null;
    }
    case 'matrix': {
      const { rows, cols, cells } = index.data;
      if (key.startsWith('m:')) {
        const i = rows.findIndex((r) => r.id === key.slice(2));
        const r = rows[i];
        if (!r) return null;
        return {
          target: 'row',
          entry: asObj(r),
          path: `rows[${i}]`,
          remove: () => void rows.splice(i, 1),
        };
      }
      if (key.startsWith('k:')) {
        const i = cols.findIndex((c) => c.id === key.slice(2));
        const c = cols[i];
        if (!c) return null;
        return {
          target: 'col',
          entry: asObj(c),
          path: `cols[${i}]`,
          remove: () => void cols.splice(i, 1),
        };
      }
      const rc = parseCellKey(key);
      if (!rc) return null;
      // A cell exists only while its row is in this index, so a hidden row hides its cells and their keys.
      if (!rows.some((r) => r.id === rc[0]) || !cols.some((c) => c.id === rc[1])) return null;
      const i = cells.findIndex((c) => c.row === rc[0] && c.col === rc[1]);
      const cell = cells[i];
      if (cell)
        return {
          target: 'cell',
          entry: asObj(cell),
          path: `cells[${i}]`,
          remove: () => void cells.splice(i, 1),
        };
      return {
        target: 'cell',
        entry: null,
        path: `cells[${cells.length}]`,
        remove: () => {},
        create: (value) => {
          const made = { row: rc[0], col: rc[1], ...value } as unknown as (typeof cells)[number];
          cells.push(made);
          return asObj(made);
        },
      };
    }
  }
}

/** The editable projection: fields from the descriptors, optionals normalised ('' for text, null for where). */
function project(target: TargetKind, entry: Obj): EntryValues {
  const out: EntryValues = {};
  for (const f of TARGETS[target].fields) {
    const v = entry[f.name];
    if (f.kind === 'where') out[f.name] = v ?? null;
    else if (f.kind === 'fields') out[f.name] = v ?? [];
    else if (f.kind === 'unit' || f.kind === 'select') out[f.name] = v;
    else out[f.name] = v ?? '';
  }
  return out;
}

/** Descriptors and current values for the entry behind `key` in `index`, or null when there is no such entry. */
export function editableEntry(index: TypedIndex, key: string): EditableEntry | null {
  const loc = locate(index, key);
  if (!loc) return null;
  const info = TARGETS[loc.target];
  return {
    target: loc.target,
    heading: info.heading,
    fields: info.fields,
    values: loc.entry ? project(loc.target, loc.entry) : null,
    deletable: loc.target !== 'col' && loc.entry !== null,
  };
}

const named = (index: TypedIndex, id: string) => {
  switch (index.kind) {
    case 'relations':
      return { relations: index.data.relations.filter((r) => r.nodes.includes(id)).length, edges: 0 };
    case 'graph':
      return { relations: 0, edges: index.data.edges.filter((e) => e.from === id || e.to === id).length };
    default:
      return { relations: 0, edges: 0 };
  }
};

/** What deleting `key` also removes from `index` (pass the gated index: only visible entries are counted). */
export function deleteImpact(
  index: TypedIndex,
  key: string,
): { relations: number; edges: number; cells: number } {
  const none = { relations: 0, edges: 0, cells: 0 };
  const loc = locate(index, key);
  if (!loc?.entry) return none;
  if (loc.target === 'rel-node' || loc.target === 'graph-node')
    return { ...none, ...named(index, String(loc.entry.id)) };
  if (loc.target === 'row' && index.kind === 'matrix')
    return { ...none, cells: index.data.cells.filter((c) => c.row === loc.entry?.id).length };
  return none;
}

// ---------------------------------------------------------------------------------------------------------------
// The patch input schema (shape only; field contents are validated by parseIndexData on the merged data).

const PATCH_MAX_BYTES = 64 * 1024;
const entryKey = z.string().min(1).max(300);
const valuesRecord = z.record(z.string().max(64), z.unknown());
export const indexEditSchema = z
  .discriminatedUnion('op', [
    z.strictObject({
      op: z.literal('update'),
      key: entryKey,
      base: valuesRecord.nullable(),
      values: valuesRecord,
    }),
    z.strictObject({ op: z.literal('delete'), key: entryKey, base: valuesRecord }),
    z.strictObject({ op: z.literal('title'), base: z.string().max(1000), title: z.string().max(1000) }),
  ])
  .refine((e) => JSON.stringify(e).length <= PATCH_MAX_BYTES, {
    message: 'That change is too large.',
  }) as unknown as z.ZodType<IndexEdit>;

// ---------------------------------------------------------------------------------------------------------------

type Applied =
  | { ok: true; title: string; data: unknown; entryPath: string | null; hiddenAfter: boolean }
  | { ok: false; refusal: EditRefusal };

const refuse = (refusal: EditRefusal): Applied => ({ ok: false, refusal });
const num = (x: unknown): number | undefined => (typeof x === 'number' ? x : undefined);

/**
 * Applies one patch to the full index and returns the whole new title and data, for `editCourseIndex` to
 * validate and store. Order of the checks:
 * 1. a draft whose revision is not the one the client read: `stale` (saving would accept unseen content);
 * 2. the key must resolve in the gated index, else `entry-gone`. A hidden key and a forged key give the same
 *    answer, so nothing about hidden entries is revealed;
 * 3. the key must resolve in the full data (it always does when 2 passed);
 * 4. the entry's current editable fields must equal `base`, else `entry-changed` with the current values;
 * 5. apply, with the cascade for deletes. A delete that would drop a hidden entry's reference is `in-use`.
 * Only the located entry (and, on a delete, its visible dependents) changes: everything else, hidden entries
 * included, is carried over as it is. `current` is never mutated.
 */
export function applyIndexEdit(
  current: Pick<CourseIndex, 'draft' | 'revision' | 'title'> & TypedIndex,
  edit: IndexEdit,
  revision: number,
  through: number | null,
): Applied {
  if (current.draft && revision !== current.revision) return refuse({ reason: 'stale' });

  if (edit.op === 'title') {
    if (edit.base !== current.title)
      return refuse({ reason: 'entry-changed', current: { title: current.title } });
    return {
      ok: true,
      title: edit.title,
      data: structuredClone(current.data),
      entryPath: null,
      hiddenAfter: false,
    };
  }

  const source = { kind: current.kind, data: current.data } as TypedIndex;
  const gated = gateIndex(source, through).index;
  if (!locate(gated, edit.key)) return refuse({ reason: 'entry-gone' });

  const full = structuredClone(source);
  const loc = locate(full, edit.key);
  if (!loc) return refuse({ reason: 'entry-gone' });

  const now = loc.entry ? project(loc.target, loc.entry) : null;
  if (edit.op === 'delete' && !loc.entry) return refuse({ reason: 'entry-gone' });
  if (edit.op === 'update' && edit.base !== null && !loc.entry) return refuse({ reason: 'entry-gone' });
  if (!isDeepStrictEqual(edit.base, now)) return refuse({ reason: 'entry-changed', current: now });

  const info = TARGETS[loc.target];

  if (edit.op === 'update') {
    const known = new Set(info.fields.map((f) => f.name));
    for (const name of Object.keys(edit.values))
      if (!known.has(name)) return refuse({ reason: 'unknown-field', name });
    const entry = loc.entry ?? (loc.create ? loc.create({}) : null);
    if (!entry) return refuse({ reason: 'entry-gone' });
    const before = now ?? {};
    for (const [name, value] of Object.entries(edit.values)) {
      if (loc.entry && isDeepStrictEqual(value, before[name])) continue;
      const kind = info.fields.find((f) => f.name === name)?.kind;
      if (kind === 'where' && value === null) delete entry[name];
      else if (kind === 'fields' && Array.isArray(value) && value.length === 0) delete entry[name];
      else if (info.optionalText.includes(name) && (value === '' || value === null)) delete entry[name];
      else entry[name] = value;
    }
    return {
      ok: true,
      title: current.title,
      data: full.data,
      entryPath: loc.path,
      hiddenAfter: hiddenAfter(full, loc.target, entry, through),
    };
  }

  // delete
  const removed = cascadeDelete(source, gated, full, loc);
  if (removed.hiddenRefs > 0) return refuse({ reason: 'in-use', hidden: removed.hiddenRefs });
  return { ok: true, title: current.title, data: full.data, entryPath: null, hiddenAfter: false };
}

/** Removes the entry and what depends on it in `full`, counting dependents the gate hides (a reason to refuse). */
function cascadeDelete(
  source: TypedIndex,
  gated: TypedIndex,
  full: TypedIndex,
  loc: Located,
): { hiddenRefs: number } {
  const entry = loc.entry;
  if (!entry) return { hiddenRefs: 0 };
  const id = String(entry.id);
  if (
    loc.target === 'rel-node' &&
    source.kind === 'relations' &&
    gated.kind === 'relations' &&
    full.kind === 'relations'
  ) {
    const visible = new Set(gated.data.relations.map((r) => r.id));
    const hiddenRefs = source.data.relations.filter((r) => r.nodes.includes(id) && !visible.has(r.id)).length;
    if (hiddenRefs > 0) return { hiddenRefs };
    full.data.relations = full.data.relations.filter((r) => !r.nodes.includes(id));
  }
  if (
    loc.target === 'graph-node' &&
    source.kind === 'graph' &&
    gated.kind === 'graph' &&
    full.kind === 'graph'
  ) {
    const visible = new Set(gated.data.edges);
    const hiddenRefs = source.data.edges.filter(
      (e) => (e.from === id || e.to === id) && !visible.has(e),
    ).length;
    if (hiddenRefs > 0) return { hiddenRefs };
    full.data.edges = full.data.edges.filter((e) => e.from !== id && e.to !== id);
  }
  if (loc.target === 'row' && full.kind === 'matrix')
    full.data.cells = full.data.cells.filter((c) => c.row !== id);
  loc.remove();
  return { hiddenRefs: 0 };
}

/** Whether the saved entry is past the marker (or linked to something that is), so the view will not show it. */
function hiddenAfter(full: TypedIndex, target: TargetKind, entry: Obj, through: number | null): boolean {
  if (through === null) return false;
  const late = (unit: number | undefined) => unit !== undefined && unit > through;
  switch (target) {
    case 'rel-node':
    case 'graph-node':
    case 'card':
    case 'row':
      return late(num(entry.unit));
    case 'relation': {
      if (late(num(entry.unit))) return true;
      if (full.kind !== 'relations') return false;
      const ids = Array.isArray(entry.nodes) ? (entry.nodes as unknown[]) : [];
      return full.data.nodes.some((n) => ids.includes(n.id) && n.unit > through);
    }
    case 'graph-edge': {
      if (late(num(entry.unit))) return true;
      if (full.kind !== 'graph') return false;
      return full.data.nodes.some((n) => (n.id === entry.from || n.id === entry.to) && n.unit > through);
    }
    default:
      return false;
  }
}
