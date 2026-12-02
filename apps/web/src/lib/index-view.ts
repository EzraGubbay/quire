// Server loader for the Indexes tab. The learned-through gate runs here, before anything is handed to a client
// component, so entries past the marker never reach the browser (not the DOM, not the RSC flight payload).
// Only the explicit IndexViewModel leaves this module; database rows (ids, project id, actor) never do.
import { gateIndex, type TypedIndex } from '@quire/shared';
import { getCourseIndex } from '@/core/indexes/store';
import { db } from '@/db/client';
import type { Project } from '@/db/schema';
import { type IndexViewModel, indexUnits, walkEntries } from '@/lib/index-entries';
import { renderMarkdown } from '@/lib/markdown';
import { projectMeta } from '@/lib/projects';

type Html = Record<string, string>;
const CACHE_CAP = 32;
/** Rendered Markdown per index revision. Every write bumps `revision`, so a hit is never stale. */
const defaultCache = new Map<string, Html>();

/**
 * Renders the Markdown of every entry once per `id:revision`, including entries the marker hides right now, so a
 * marker change never re-renders. The result stays in server memory: callers pick only the visible keys.
 */
export async function renderAll(
  id: string,
  revision: number,
  index: TypedIndex,
  render: (md: string) => Promise<string> = renderMarkdown,
  cache: Map<string, Html> = defaultCache,
): Promise<Html> {
  const k = `${id}:${revision}`;
  const hit = cache.get(k);
  if (hit) {
    cache.delete(k);
    cache.set(k, hit);
    return hit;
  }
  const entries = walkEntries(index).filter((e) => e.md);
  const rendered = await Promise.all(
    entries.map(async (e) => [e.key, await render(e.md as string)] as const),
  );
  const html: Html = Object.fromEntries(rendered);
  cache.set(k, html);
  while (cache.size > CACHE_CAP) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return html;
}

/** The gated view model of one index, or null when the course has no index with that key. */
export async function loadIndexView(project: Project, key: string): Promise<IndexViewModel | null> {
  const row = await getCourseIndex(db, project.id, key);
  if (!row) return null;
  const marker = projectMeta(project).learnedThrough.lecture;
  // Only {kind, data} goes into the gate, so nothing else on the row can leak through a spread.
  const { index, hidden } = gateIndex({ kind: row.kind, data: row.data } as TypedIndex, marker);
  const all = await renderAll(row.id, row.revision, { kind: row.kind, data: row.data } as TypedIndex);
  const html: Html = {};
  for (const e of walkEntries(index)) {
    const h = all[e.key];
    if (h !== undefined) html[e.key] = h;
  }
  return {
    key: row.key,
    title: row.title,
    draft: row.draft,
    index,
    marker,
    hidden,
    units: indexUnits(index),
    html,
    hrefs: {},
  };
}
