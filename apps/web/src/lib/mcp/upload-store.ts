// The small SQL helpers behind the MCP write tools' idempotency checks. Split from upload.ts so the pure
// orchestration there unit-tests with these mocked, while upload.db.integration.test.ts runs them for real.
import { and, eq, sql } from 'drizzle-orm';
import { findDuplicate } from '@/core/intake/dedupe';
import { db } from '@/db/client';
import { type Document, documents, type Note, notes } from '@/db/schema';

/**
 * An existing document in the project with the same source bytes (see `core/intake/dedupe`: legacy rows without
 * a hash are hashed lazily, whatever their size). `_size` is kept for callers; it no longer gates anything.
 */
export async function findDuplicatePdf(
  projectId: string,
  hash: string,
  _size?: number,
): Promise<Document | undefined> {
  return findDuplicate(db, projectId, hash);
}

export async function setContentHash(documentId: string, hash: string): Promise<void> {
  await db.update(documents).set({ contentHash: hash }).where(eq(documents.id, documentId));
}

/** A note with this title (case-insensitive: wiki links resolve that way). */
export async function findNoteByTitle(projectId: string, title: string): Promise<Note | undefined> {
  const [row] = await db
    .select()
    .from(notes)
    .where(and(eq(notes.projectId, projectId), sql`lower(${notes.title}) = lower(${title})`))
    .limit(1);
  return row;
}

/** A Markdown document with exactly this title and body. */
export async function findMarkdownDoc(
  projectId: string,
  title: string,
  body: string,
): Promise<Document | undefined> {
  const [row] = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.projectId, projectId),
        eq(documents.kind, 'markdown'),
        eq(documents.title, title),
        eq(documents.markdownBody, body),
      ),
    )
    .limit(1);
  return row;
}

/**
 * A paper already in the project, by arXiv base id (any `vN`) or DOI (case-insensitive). Scoped to the project.
 * `arxivId` is the id without a version suffix.
 */
export async function findPaperByRef(
  projectId: string,
  ref: { arxivId?: string | null; doi?: string | null },
): Promise<Document | undefined> {
  const conds = [];
  if (ref.arxivId) {
    const base = ref.arxivId.replace(/v\d+$/i, '');
    conds.push(sql`regexp_replace(${documents.arxivId}, 'v[0-9]+$', '') = ${base}`);
  }
  if (ref.doi) conds.push(sql`lower(${documents.doi}) = lower(${ref.doi})`);
  if (conds.length === 0) return undefined;
  const [row] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.projectId, projectId), sql`(${sql.join(conds, sql` or `)})`))
    .limit(1);
  return row;
}
