// Mappers from the notes table to the mobile v1 Note / NoteSummary wire shapes (read-only).
import type { NoteContext } from '@/core/notes/context';
import type { Note as NoteRow } from '@/db/schema';
import { extractWikiLinks, normalizeMathDelimiters } from '@/lib/markdown';
import type { Note, NoteLink, NoteSummary } from './schema';

export type { NoteContext } from '@/core/notes/context';

export function toNoteSummary(row: NoteRow, ctx: NoteContext = {}): NoteSummary {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    ...(ctx.folder ? { folder: ctx.folder } : {}),
    ...(ctx.session ? { session: ctx.session } : {}),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * `markdown` is the raw body, passed through verbatim (wiki-links and LaTeX intact). `bodyNormalized` is the same
 * text after the web app's math-delimiter normalizer, ready to render.
 */
export function toNote(row: NoteRow, ctx: NoteContext = {}, links: NoteLink[] = []): Note {
  return {
    ...toNoteSummary(row, ctx),
    markdown: row.body,
    bodyNormalized: normalizeMathDelimiters(row.body),
    links,
  };
}

/** Resolves one raw wiki name (anchor included) to the entity it opens, or undefined. */
export type NoteLinkResolver = (name: string) => Promise<{ kind: string; id: string } | undefined>;

/** One entry per distinct `[[target]]` in first-appearance order, resolved once each with the web's rules. */
export async function noteLinks(body: string, resolve: NoteLinkResolver): Promise<NoteLink[]> {
  const targets = extractWikiLinks(body);
  const hits = await Promise.all(targets.map((t) => resolve(t)));
  return targets.map((target, i) => ({
    target,
    resolvedId: hits[i]?.id ?? null,
    kind: hits[i]?.kind ?? null,
  }));
}
