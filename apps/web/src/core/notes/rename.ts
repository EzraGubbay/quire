// Renaming a note from outside the editor (the MCP servers). The note keeps its id, text, folder and session, and the
// links that point at it. Its slug follows the title, as in the web app. The new name must be free in the whole
// project, whatever kind of item holds it: names are how the user tells items apart, and how [[wiki links]] resolve.
import { slugify } from '@quire/shared';
import { and, eq, ne, sql } from 'drizzle-orm';
import { MAX_TITLE } from '@/core/intake/title';
import type { Db } from '@/db/client';
import { documents, links, type Note, notes, projects, sources } from '@/db/schema';
import { freeSlug } from '@/lib/notes';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface NamedItem {
  kind: 'note' | 'document' | 'source';
  id: string;
  title: string;
}

export type RenameNoteResult =
  | { status: 'renamed' | 'unchanged'; note: Note; previousTitle: string }
  | { status: 'title-taken'; by: NamedItem }
  | { status: 'not-found' }
  /** Empty, too long, or with a line break or another control character. */
  | { status: 'invalid-title' };

/** Another item of the project with this title, ignoring case. */
async function holderOf(
  tx: Tx,
  projectId: string,
  title: string,
  noteId: string,
): Promise<NamedItem | undefined> {
  for (const [kind, t] of [
    ['note', notes],
    ['document', documents],
    ['source', sources],
  ] as const) {
    const [row] = await tx
      .select({ id: t.id, title: t.title })
      .from(t)
      .where(and(eq(t.projectId, projectId), ne(t.id, noteId), sql`lower(${t.title}) = lower(${title})`))
      .limit(1);
    if (row) return { kind, ...row };
  }
  return undefined;
}

/** Links that were waiting for this name now lead to the note. */
async function adoptWaitingLinks(tx: Tx, projectId: string, noteId: string, title: string): Promise<void> {
  const waiting = await tx
    .select({ id: links.id, fromKind: links.fromKind, fromId: links.fromId, kind: links.kind })
    .from(links)
    .where(and(eq(links.projectId, projectId), sql`lower(${links.unresolved}) = lower(${title})`));
  for (const l of waiting) {
    const [linked] = await tx
      .select({ id: links.id })
      .from(links)
      .where(
        and(
          eq(links.fromKind, l.fromKind),
          eq(links.fromId, l.fromId),
          eq(links.toKind, 'note'),
          eq(links.toId, noteId),
          eq(links.kind, l.kind),
          ne(links.id, l.id),
        ),
      )
      .limit(1);
    // One link of a kind per pair, and none from the note to itself.
    if (linked || l.fromId === noteId) await tx.delete(links).where(eq(links.id, l.id));
    else
      await tx
        .update(links)
        .set({ toKind: 'note', toId: noteId, unresolved: null })
        .where(eq(links.id, l.id));
  }
}

/** Gives the note a new title. Refuses a title that another note, document or source of the project already has. */
export async function renameNote(
  db: Db,
  projectId: string,
  noteId: string,
  newTitle: string,
): Promise<RenameNoteResult> {
  const title = newTitle.trim();
  if (!title || title.length > MAX_TITLE || /\p{Cc}/u.test(title)) return { status: 'invalid-title' };
  return db.transaction(async (tx): Promise<RenameNoteResult> => {
    // One rename at a time per project, so two notes cannot take the same name together. This lock mode lets other
    // writers keep inserting rows that reference the project.
    await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for('no key update');
    const [row] = await tx
      .select()
      .from(notes)
      .where(and(eq(notes.id, noteId), eq(notes.projectId, projectId)))
      .for('update');
    if (!row) return { status: 'not-found' };
    if (row.title === title) return { status: 'unchanged', note: row, previousTitle: row.title };
    const by = await holderOf(tx, projectId, title, noteId);
    if (by) return { status: 'title-taken', by };
    const slug = await freeSlug(projectId, slugify(title), noteId, tx);
    const [note] = await tx
      .update(notes)
      .set({ title, slug, updatedAt: new Date() })
      .where(eq(notes.id, noteId))
      .returning();
    if (!note) throw new Error('note vanished under its row lock');
    await adoptWaitingLinks(tx, projectId, noteId, title);
    return { status: 'renamed', note, previousTitle: row.title };
  });
}
