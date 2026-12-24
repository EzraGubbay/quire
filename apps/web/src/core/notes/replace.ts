// Replacing a note's text from outside the editor (the MCP servers). The note keeps its id, title, slug, folder and
// session, so everything that points at it still does. The caller proves which text it read by passing that text's
// version: an edit or a rename made since is never overwritten.
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { type Note, notes } from '@/db/schema';

/** Identifies a note's title and text. Moving or tagging the note does not change it. */
export const noteVersion = (n: Pick<Note, 'title' | 'body'>): string =>
  createHash('sha256')
    .update(JSON.stringify([n.title, n.body]))
    .digest('hex')
    .slice(0, 16);

export interface ReplaceNoteDeps {
  /** Rewrites the wiki-link edges that leave the note. */
  syncLinks(projectId: string, fromKind: 'note', fromId: string, body: string): Promise<void>;
}

export type ReplaceNoteResult =
  | { status: 'replaced' | 'unchanged'; note: Note }
  | { status: 'conflict'; reason: 'not-found' | 'generating' | 'stale' };

/**
 * Replaces the whole text under a row lock:
 * - no such note in the project: `not-found`;
 * - synthesis is still writing it: `generating`;
 * - identical text: `unchanged`, nothing written, so a retry after a lost response is a no-op;
 * - title or text changed since `version` was read: `stale`.
 */
export async function replaceNoteBody(
  db: Db,
  projectId: string,
  noteId: string,
  input: { version: string; body: string },
  deps: ReplaceNoteDeps,
): Promise<ReplaceNoteResult> {
  const result = await db.transaction(async (tx): Promise<ReplaceNoteResult> => {
    const [row] = await tx
      .select()
      .from(notes)
      .where(and(eq(notes.id, noteId), eq(notes.projectId, projectId)))
      .for('update');
    if (!row) return { status: 'conflict', reason: 'not-found' };
    if (row.status === 'generating') return { status: 'conflict', reason: 'generating' };
    if (row.body === input.body) return { status: 'unchanged', note: row };
    if (noteVersion(row) !== input.version) return { status: 'conflict', reason: 'stale' };
    const [note] = await tx
      .update(notes)
      .set({ body: input.body, updatedAt: new Date() })
      .where(eq(notes.id, row.id))
      .returning();
    if (!note) throw new Error('note vanished under its row lock');
    return { status: 'replaced', note };
  });
  if (result.status === 'replaced') await deps.syncLinks(projectId, 'note', noteId, input.body);
  return result;
}
