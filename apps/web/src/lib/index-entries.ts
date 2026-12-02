// Pure, client-safe helpers for course indexes: the view model the Indexes tab passes to the browser and a walker
// over every entry of every kind. Nothing here reads the database, so the server loader and the client views share it.
import type { indexWhereSchema, TypedIndex } from '@quire/shared';
import type { z } from 'zod';

export type IndexWhere = z.infer<typeof indexWhereSchema>;

/**
 * Everything the browser gets for one index. It is built after the learned-through gate, so entries past the marker
 * are absent from `index`, `html` and `hrefs`. Row fields (id, projectId, actorLogin, createdAt) never appear here.
 */
export interface IndexViewModel {
  key: string;
  title: string;
  draft: boolean;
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
      const seen = new Map<string, number>();
      for (const e of index.data.edges) {
        const base = `e:${e.from}:${e.to}`;
        const nth = seen.get(base) ?? 0;
        seen.set(base, nth + 1);
        out.push({ key: `${base}:${nth}`, unit: e.unit, title: e.label, where: e.where });
      }
      break;
    }
    case 'cards': {
      const seen = new Map<number, number>();
      for (const c of index.data.cards) {
        const nth = seen.get(c.unit) ?? 0;
        seen.set(c.unit, nth + 1);
        out.push({ key: `c:${c.unit}:${nth}`, unit: c.unit, title: c.title, where: c.where });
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

/** The distinct units that appear in the index, ascending. */
export function indexUnits(index: TypedIndex): number[] {
  return [...new Set(walkEntries(index).map((e) => e.unit))].sort((a, b) => a - b);
}
