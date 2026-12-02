// Pure, client-safe helpers for course indexes: the view model the Indexes tab passes to the browser and a walker
// over every entry of every kind. Nothing here reads the database, so the server loader and the client views share it.
import type { indexWhereSchema, TypedIndex } from '@quire/shared';
import type { z } from 'zod';

export type IndexWhere = z.infer<typeof indexWhereSchema>;

/**
 * Everything the browser gets for one index. It is built after the learned-through gate, so entries past the marker
 * are absent from `index`, `html` and `hrefs`. Row fields (id, projectId, actorLogin, createdAt) never appear here; `revision` is the one counter that does.
 */
export interface IndexViewModel {
  key: string;
  title: string;
  draft: boolean;
  /** The stored revision, a plain counter. Edits send it back so a draft that changed meanwhile is not accepted unseen. */
  revision: number;
  /** Gated by the course marker. */
  index: TypedIndex;
  /** The course's learned-through lecture; null means everything is shown. */
  marker: number | null;
  /** Top-level entries hidden by the marker, as counted by `gateIndex`. */
  hidden: number;
  /** Distinct units in `index`, ascending. */
  units: number[];
  /** Entry key -> rendered Markdown, for visible entries with a Markdown field. */
  html: Record<string, string>;
  /** Entry key -> where-taught link, for entries whose target exists. */
  hrefs: Record<string, string>;
}

export interface IndexEntry {
  /** Stable under gating: built from unit numbers and ids, never from positions in a gated list. */
  key: string;
  unit: number;
  title: string;
  /** The Markdown field of the entry, when it has one (tree items and relations only). */
  md?: string;
  where?: IndexWhere;
}

export const treeUnitKey = (unit: number) => `u:${unit}`;
export const treeItemKey = (unit: number, section: number, item: number) => `t:${unit}:${section}:${item}`;
export const relNodeKey = (id: string) => `n:${id}`;
export const relationKey = (id: string) => `r:${id}`;
/** An edge key is built from its endpoints and unit, so it stays the same when other edges are gated away. */
export const edgeKey = (from: string, to: string, unit: number, nth: number) =>
  `e:${JSON.stringify([from, to, unit, nth])}`;
export const cellKey = (row: string, col: string) => `x:${JSON.stringify([row, col])}`;
export const colKey = (id: string) => `k:${id}`;
/** `c:<unit>:<nth>`, with nth counted within the unit; all cards of a unit gate together. */
export const cardKey = (unit: number, nth: number) => `c:${unit}:${nth}`;

/** Every entry of the index in display order, with its title and unit. */
export function walkEntries(index: TypedIndex): IndexEntry[] {
  const out: IndexEntry[] = [];
  switch (index.kind) {
    case 'tree':
      for (const u of index.data.units) {
        out.push({ key: treeUnitKey(u.unit), unit: u.unit, title: u.title });
        u.sections.forEach((sec, si) => {
          sec.items.forEach((it, ii) => {
            out.push({
              key: treeItemKey(u.unit, si, ii),
              unit: u.unit,
              title: it.title,
              md: it.body,
              where: it.where,
            });
          });
        });
      }
      break;
    case 'relations':
      for (const n of index.data.nodes)
        out.push({ key: relNodeKey(n.id), unit: n.unit, title: n.label, md: n.body, where: n.where });
      for (const r of index.data.relations)
        out.push({ key: relationKey(r.id), unit: r.unit, title: r.title, md: r.why, where: r.where });
      break;
    case 'graph': {
      for (const n of index.data.nodes)
        out.push({ key: `g:${n.id}`, unit: n.unit, title: n.label, where: n.where });
      // nth counts within (from, to, unit): edges that share all three always gate together, so it is stable.
      const seen = new Map<string, number>();
      for (const e of index.data.edges) {
        const group = JSON.stringify([e.from, e.to, e.unit]);
        const nth = seen.get(group) ?? 0;
        seen.set(group, nth + 1);
        out.push({ key: edgeKey(e.from, e.to, e.unit, nth), unit: e.unit, title: e.label, where: e.where });
      }
      break;
    }
    case 'cards': {
      const seen = new Map<number, number>();
      for (const c of index.data.cards) {
        const nth = seen.get(c.unit) ?? 0;
        seen.set(c.unit, nth + 1);
        out.push({ key: cardKey(c.unit, nth), unit: c.unit, title: c.title, where: c.where });
      }
      break;
    }
    case 'matrix':
      for (const r of index.data.rows)
        out.push({ key: `m:${r.id}`, unit: r.unit, title: r.label, where: r.where });
      break;
  }
  return out;
}

/**
 * Every Markdown field of the index with its entry key, empty fields skipped. Tree and relations keep the keys of
 * `walkEntries`; the other kinds add a suffix or a key of their own (`#cue`, `#body`, `#f<i>` on a card; a cell's
 * note; a graph node's and an edge's body). The keys are as stable under gating as the entry keys.
 */
export function walkMarkdown(index: TypedIndex): Array<{ key: string; md: string }> {
  const out: Array<{ key: string; md: string }> = [];
  const add = (key: string, md: string | undefined) => {
    if (md) out.push({ key, md });
  };
  switch (index.kind) {
    case 'tree':
    case 'relations':
      for (const e of walkEntries(index)) add(e.key, e.md);
      break;
    case 'graph': {
      for (const n of index.data.nodes) add(`g:${n.id}`, n.body);
      const keys = walkEntries(index).filter((e) => e.key.startsWith('e:'));
      index.data.edges.forEach((e, i) => {
        add(keys[i]?.key ?? '', e.body);
      });
      break;
    }
    case 'cards': {
      const keys = walkEntries(index);
      index.data.cards.forEach((c, i) => {
        const base = keys[i]?.key ?? '';
        add(`${base}#cue`, c.cue);
        add(`${base}#body`, c.body);
        (c.fields ?? []).forEach((f, fi) => {
          add(`${base}#f${fi}`, f.value);
        });
      });
      break;
    }
    case 'matrix':
      for (const c of index.data.cells) add(cellKey(c.row, c.col), c.note);
      break;
  }
  return out;
}

/** The distinct units that appear in the index, ascending. */
export function indexUnits(index: TypedIndex): number[] {
  return [...new Set(walkEntries(index).map((e) => e.unit))].sort((a, b) => a - b);
}

/** The session and document targets a where-taught link may point at, as resolved by the server. */
export interface WhereTargets {
  /** The course's base path, such as `/c/algo`. */
  base: string;
  /** Sessions in display order; the first match for a kind and number wins. */
  sessions: Array<{ id: string; kind: IndexWhere['kind']; number: number }>;
  /** Ids of documents that exist in this course. */
  docIds: ReadonlySet<string>;
}

/** The text of a where link: `Lecture 3`, or `Lecture 3, p. 12` when the entry names a page. */
export function whereLabel(where: IndexWhere): string {
  const kind = where.kind === 'lecture' ? 'Lecture' : 'Recitation';
  return where.page === undefined ? `${kind} ${where.number}` : `${kind} ${where.number}, p. ${where.page}`;
}

/**
 * Where a where-link points, or undefined when its target does not exist (the label is then plain text). The file
 * wins over the session. Ids come from the database lookups in `targets`, never from the stored text itself.
 */
export function whereHref(where: IndexWhere, targets: WhereTargets): string | undefined {
  const { base, sessions, docIds } = targets;
  if (where.fileId !== undefined && docIds.has(where.fileId)) {
    const page = where.page === undefined ? '' : `?page=${where.page}`;
    return `${base}/documents/${where.fileId}${page}`;
  }
  const session = sessions.find((x) => x.kind === where.kind && x.number === where.number);
  if (!session) return undefined;
  return `${base}/${where.kind === 'lecture' ? 'lectures' : 'recitations'}/${session.id}`;
}
