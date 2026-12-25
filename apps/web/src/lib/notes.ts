import { type EntityKind, slugify } from '@quire/shared';
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { sessionNote } from '@/core/notes/context';
import { db } from '@/db/client';
import { annotations, documents, folders, links, type Note, notes, sessions, sources } from '@/db/schema';
import { extractWikiLinks } from './markdown';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listNotes(projectId: string): Promise<Note[]> {
  return db.select().from(notes).where(eq(notes.projectId, projectId)).orderBy(desc(notes.updatedAt));
}

export { sessionNote };

/**
 * Unlink notes tied to a session (session_id → null) WITHOUT deleting them, optionally keeping one tied.
 * Used when a lecture's note is switched or re-created: the previously tied note stays in Notes, just no longer
 * attached to the session.
 */
export async function clearSessionNote(
  projectId: string,
  sessionId: string,
  exceptId?: string,
): Promise<void> {
  const where = exceptId
    ? and(eq(notes.projectId, projectId), eq(notes.sessionId, sessionId), ne(notes.id, exceptId))
    : and(eq(notes.projectId, projectId), eq(notes.sessionId, sessionId));
  await db.update(notes).set({ sessionId: null, updatedAt: new Date() }).where(where);
}

/**
 * The working note beside a lecture or recitation deck: the raw note of the session the document belongs to, when
 * it has any text. Ask sends it along with the slides.
 */
export async function deckNote(
  projectId: string,
  documentId: string,
): Promise<{ note: Note; sessionKind: string } | undefined> {
  const [d] = await db
    .select({ sessionId: documents.sessionId, kind: sessions.kind })
    .from(documents)
    .innerJoin(sessions, eq(sessions.id, documents.sessionId))
    .where(and(eq(documents.projectId, projectId), eq(documents.id, documentId)))
    .limit(1);
  if (!d?.sessionId) return undefined;
  const note = await sessionNote(projectId, d.sessionId);
  return note?.body.trim() ? { note, sessionKind: d.kind } : undefined;
}

/** True when the folder is one of the project's notes folders. A folder of another project reads as missing. */
export async function isNoteFolder(projectId: string, folderId: string): Promise<boolean> {
  // A malformed id would reach the uuid column and come back as a database error.
  if (!UUID_RE.test(folderId)) return false;
  const [row] = await db
    .select({ id: folders.id })
    .from(folders)
    .where(and(eq(folders.id, folderId), eq(folders.projectId, projectId), eq(folders.scope, 'notes')))
    .limit(1);
  return !!row;
}

/** Moves the note into one of its project's notes folders (or the top level). Any other folder is a no-op. */
export async function moveNote(projectId: string, id: string, folderId: string | null): Promise<void> {
  if (folderId !== null && !(await isNoteFolder(projectId, folderId))) return;
  await db
    .update(notes)
    .set({ folderId, updatedAt: new Date() })
    .where(and(eq(notes.id, id), eq(notes.projectId, projectId)));
}

/** Splits "Name#anchor" into the link target name and its optional anchor (heading slug or slide number). */
export function splitWikiName(name: string): { name: string; anchor: string | null } {
  const i = name.indexOf('#');
  if (i < 0) return { name: name.trim(), anchor: null };
  return { name: name.slice(0, i).trim(), anchor: name.slice(i + 1).trim() || null };
}

export async function getNote(projectId: string, id: string): Promise<Note | undefined> {
  const rows = await db
    .select()
    .from(notes)
    .where(and(eq(notes.id, id), eq(notes.projectId, projectId)))
    .limit(1);
  return rows[0];
}

export async function getNoteBySlug(projectId: string, slug: string): Promise<Note | undefined> {
  const rows = await db
    .select()
    .from(notes)
    .where(and(eq(notes.slug, slug), eq(notes.projectId, projectId)))
    .limit(1);
  return rows[0];
}

export interface Target {
  kind: EntityKind;
  id: string;
  title: string;
}

/**
 * True when the name ends in an odd run of backslashes. Used as an ILIKE pattern, such a name ends with a dangling
 * escape character and Postgres rejects the whole query, so it can never match a title and is treated as unresolved.
 */
export function endsWithLikeEscape(name: string): boolean {
  return /(?:^|[^\\])(?:\\\\)*\\$/.test(name);
}

/** Resolves a wiki-link name to a note or document in the project, by title (case-insensitive) or note slug. */
export async function resolveTarget(projectId: string, name: string): Promise<Target | undefined> {
  const clean = name.trim();
  if (!clean || endsWithLikeEscape(clean)) return undefined;
  const [note] = await db
    .select({ id: notes.id, title: notes.title })
    .from(notes)
    .where(and(eq(notes.projectId, projectId), or(ilike(notes.title, clean), eq(notes.slug, slugify(clean)))))
    .limit(1);
  if (note) return { kind: 'note', ...note };
  const [doc] = await db
    .select({ id: documents.id, title: documents.title })
    .from(documents)
    .where(and(eq(documents.projectId, projectId), ilike(documents.title, clean)))
    .limit(1);
  if (doc) return { kind: 'document', ...doc };
  const [src] = await db
    .select({ id: sources.id, title: sources.title })
    .from(sources)
    .where(and(eq(sources.projectId, projectId), ilike(sources.title, clean)))
    .limit(1);
  if (src) return { kind: 'source', ...src };
  return undefined;
}

export async function freeSlug(
  projectId: string,
  base: string,
  excludeId?: string,
  exec: Pick<typeof db, 'select'> = db,
): Promise<string> {
  const rows = await exec
    .select({ slug: notes.slug, id: notes.id })
    .from(notes)
    .where(and(eq(notes.projectId, projectId), sql`${notes.slug} like ${`${base}%`}`));
  const taken = new Set(rows.filter((r) => r.id !== excludeId).map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

export interface CreateNoteOptions {
  folderId?: string | null;
  sessionId?: string | null;
  status?: Note['status'];
}

export async function createNote(
  projectId: string,
  title: string,
  body = '',
  opts: CreateNoteOptions = {},
): Promise<Note> {
  const clean = title.trim() || 'Untitled';
  const slug = await freeSlug(projectId, slugify(clean));
  const [row] = await db
    .insert(notes)
    .values({
      projectId,
      title: clean,
      slug,
      body,
      folderId: opts.folderId ?? null,
      sessionId: opts.sessionId ?? null,
      status: opts.status ?? 'ready',
    })
    .returning();
  if (!row) throw new Error('insert returned no row');
  await syncLinks(projectId, 'note', row.id, body);
  await adoptUnresolved(projectId, row.id, clean);
  return row;
}

/** Changes anything but the title, which has its own rules: see `renameNote` in core/notes/rename. */
export async function updateNote(
  projectId: string,
  id: string,
  patch: {
    body?: string;
    tags?: string[];
    folderId?: string | null;
    sessionId?: string | null;
    status?: Note['status'];
    error?: string | null;
  },
): Promise<Note | undefined> {
  const current = await getNote(projectId, id);
  if (!current) return undefined;
  const values: Partial<Note> = { updatedAt: new Date() };
  if (patch.body !== undefined) values.body = patch.body;
  if (patch.tags !== undefined) values.tags = patch.tags;
  if (patch.folderId !== undefined) values.folderId = patch.folderId;
  if (patch.sessionId !== undefined) values.sessionId = patch.sessionId;
  if (patch.status !== undefined) values.status = patch.status;
  if (patch.error !== undefined) values.error = patch.error;
  const [row] = await db.update(notes).set(values).where(eq(notes.id, id)).returning();
  if (patch.body !== undefined) await syncLinks(projectId, 'note', id, patch.body);
  return row;
}

export async function deleteNote(projectId: string, id: string): Promise<void> {
  await db.delete(notes).where(and(eq(notes.id, id), eq(notes.projectId, projectId)));
  await db
    .delete(links)
    .where(and(eq(links.projectId, projectId), or(eq(links.fromId, id), eq(links.toId, id))));
}

/** Rewrites the wiki-link edges leaving `from` to match the body's [[links]]. Unresolved names are kept as dangling edges. */
export async function syncLinks(
  projectId: string,
  fromKind: EntityKind,
  fromId: string,
  body: string,
): Promise<void> {
  // "[[Lecture 2#14]]" and "[[Lecture 2]]" are the same edge; anchors are only used when following the link.
  const names = [
    ...new Set(
      extractWikiLinks(body)
        .map((n) => splitWikiName(n).name)
        .filter(Boolean),
    ),
  ];
  await db
    .delete(links)
    .where(
      and(
        eq(links.projectId, projectId),
        eq(links.fromKind, fromKind),
        eq(links.fromId, fromId),
        eq(links.kind, 'wiki'),
      ),
    );
  if (names.length === 0) return;
  const rows: (typeof links.$inferInsert)[] = [];
  for (const name of names) {
    const target = await resolveTarget(projectId, name);
    if (target && !(target.kind === fromKind && target.id === fromId)) {
      rows.push({ projectId, fromKind, fromId, toKind: target.kind, toId: target.id, kind: 'wiki' });
    } else if (!target) {
      // Dangling: point at the source itself so the row is unique, and keep the name for later adoption.
      rows.push({
        projectId,
        fromKind,
        fromId,
        toKind: fromKind,
        toId: fromId,
        kind: 'wiki',
        unresolved: name,
      });
    }
  }
  if (rows.length > 0) await db.insert(links).values(rows).onConflictDoNothing();
}

/** When a note is created, dangling links with that name start pointing at it. */
async function adoptUnresolved(projectId: string, noteId: string, title: string): Promise<void> {
  await db
    .update(links)
    .set({ toKind: 'note', toId: noteId, unresolved: null })
    .where(and(eq(links.projectId, projectId), ilike(links.unresolved, title.trim())));
}

export interface Backlink {
  fromKind: EntityKind;
  fromId: string;
  title: string;
  /** Project-relative path when the source is not itself a page (annotations open their host document). */
  href?: string;
}

/** Links into the entity. Their sources are read from this project only: a link naming another project's row shows nothing. */
export async function backlinksTo(projectId: string, kind: EntityKind, id: string): Promise<Backlink[]> {
  const rows = await db
    .select({ fromKind: links.fromKind, fromId: links.fromId })
    .from(links)
    .where(
      and(
        eq(links.projectId, projectId),
        eq(links.toKind, kind),
        eq(links.toId, id),
        sql`${links.unresolved} is null`,
      ),
    );
  if (rows.length === 0) return [];
  const noteIds = rows.filter((r) => r.fromKind === 'note').map((r) => r.fromId);
  const docIds = rows.filter((r) => r.fromKind === 'document').map((r) => r.fromId);
  const annoIds = rows.filter((r) => r.fromKind === 'annotation').map((r) => r.fromId);
  const [ns, ds, as] = await Promise.all([
    noteIds.length
      ? db
          .select({ id: notes.id, title: notes.title })
          .from(notes)
          .where(and(eq(notes.projectId, projectId), inArray(notes.id, noteIds)))
      : [],
    docIds.length
      ? db
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(and(eq(documents.projectId, projectId), inArray(documents.id, docIds)))
      : [],
    annoIds.length
      ? db
          .select({
            id: annotations.id,
            body: annotations.body,
            quote: annotations.quote,
            documentId: annotations.documentId,
            docTitle: documents.title,
          })
          .from(annotations)
          .leftJoin(
            documents,
            and(eq(documents.id, annotations.documentId), eq(documents.projectId, projectId)),
          )
          .where(and(eq(annotations.projectId, projectId), inArray(annotations.id, annoIds)))
      : [],
  ]);
  const titles = new Map<string, string>([
    ...ns.map((n): [string, string] => [`note:${n.id}`, n.title]),
    ...ds.map((d): [string, string] => [`document:${d.id}`, d.title]),
    ...as.map((a): [string, string] => [
      `annotation:${a.id}`,
      `“${(a.body || a.quote).slice(0, 60)}” · ${a.docTitle ?? 'annotation'}`,
    ]),
  ]);
  const hrefs = new Map(
    as.filter((a) => a.documentId).map((a): [string, string] => [a.id, `documents/${a.documentId}`]),
  );
  return rows
    .map((r) => ({ ...r, title: titles.get(`${r.fromKind}:${r.fromId}`) ?? '', href: hrefs.get(r.fromId) }))
    .filter((r) => r.title)
    .sort((a, b) => a.title.localeCompare(b.title));
}

export async function unresolvedFrom(projectId: string, kind: EntityKind, id: string): Promise<string[]> {
  const rows = await db
    .select({ name: links.unresolved })
    .from(links)
    .where(
      and(
        eq(links.projectId, projectId),
        eq(links.fromKind, kind),
        eq(links.fromId, id),
        sql`${links.unresolved} is not null`,
      ),
    )
    .orderBy(asc(links.unresolved));
  return rows.map((r) => r.name ?? '').filter(Boolean);
}

/** Titles of everything a wiki link can point at, for editor autocomplete. */
export async function linkTargets(projectId: string): Promise<string[]> {
  const [ns, ds, ss] = await Promise.all([
    db.select({ t: notes.title }).from(notes).where(eq(notes.projectId, projectId)),
    db.select({ t: documents.title }).from(documents).where(eq(documents.projectId, projectId)),
    db.select({ t: sources.title }).from(sources).where(eq(sources.projectId, projectId)),
  ]);
  return [...new Set([...ns.map((r) => r.t), ...ds.map((r) => r.t), ...ss.map((r) => r.t)])].sort((a, b) =>
    a.localeCompare(b),
  );
}
