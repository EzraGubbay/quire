// Server loader for the Indexes tab. The learned-through gate runs here, before anything is handed to a client
// component, so entries past the marker never reach the browser (not the DOM, not the RSC flight payload).
// Only the explicit IndexViewModel leaves this module; database rows (ids, project id, actor) never do.
import { gateIndex, type TypedIndex } from '@quire/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { getCourseIndex } from '@/core/indexes/store';
import { db } from '@/db/client';
import { documents, type Project } from '@/db/schema';
import { type IndexViewModel, indexUnits, walkEntries, whereHref } from '@/lib/index-entries';
import { renderMarkdown } from '@/lib/markdown';
import { projectBase, projectMeta } from '@/lib/projects';
import { listSessions } from '@/lib/sessions';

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

/** The where-link of every visible entry whose target exists. Documents are looked up inside this project only. */
async function resolveHrefs(project: Project, index: TypedIndex): Promise<Record<string, string>> {
  const entries = walkEntries(index).filter((e) => e.where);
  if (entries.length === 0) return {};
  const fileIds = [...new Set(entries.flatMap((e) => (e.where?.fileId ? [e.where.fileId] : [])))];
  const [sessions, docs] = await Promise.all([
    listSessions(project.id),
    fileIds.length === 0
      ? Promise.resolve([])
      : db
          .select({ id: documents.id })
          .from(documents)
          .where(and(eq(documents.projectId, project.id), inArray(documents.id, fileIds))),
  ]);
  const targets = { base: projectBase(project), sessions, docIds: new Set(docs.map((d) => d.id)) };
  const hrefs: Record<string, string> = {};
  for (const e of entries) {
    const href = e.where ? whereHref(e.where, targets) : undefined;
    if (href) hrefs[e.key] = href;
  }
  return hrefs;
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
    hrefs: await resolveHrefs(project, index),
  };
}
