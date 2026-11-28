// Note rules shared by every transport: each note's folder and session context, and which note is a session's note. Plain Drizzle reads (no
// Next-coupled lib); the context reads are injectable so the builder unit-tests with fakes.
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { documentMarkdown } from '@/core/markdown/document';
import { db } from '@/db/client';
import { type Folder, folders, type Note, notes, type Session, sessions } from '@/db/schema';

export interface NoteContext {
  folder?: string;
  session?: Pick<Session, 'kind' | 'number'>;
}

export interface NoteContextSources {
  folders(projectId: string): Promise<Pick<Folder, 'id' | 'name'>[]>;
  sessions(projectId: string): Promise<Pick<Session, 'id' | 'kind' | 'number'>[]>;
}

export const DB_NOTE_SOURCES: NoteContextSources = {
  // Notes folders only: matches the web note page and research list_project_files.
  folders: (projectId) =>
    db
      .select({ id: folders.id, name: folders.name })
      .from(folders)
      .where(and(eq(folders.projectId, projectId), eq(folders.scope, 'notes'))),
  sessions: (projectId) =>
    db
      .select({ id: sessions.id, kind: sessions.kind, number: sessions.number })
      .from(sessions)
      .where(eq(sessions.projectId, projectId)),
};

type NoteRef = Pick<Note, 'id' | 'folderId' | 'sessionId'>;

/** Pure. A missing folder or session gives undefined; `session` is a fresh {kind, number}, never the row. */
export function buildNoteContexts(
  rows: NoteRef[],
  fs: Pick<Folder, 'id' | 'name'>[],
  ss: Pick<Session, 'id' | 'kind' | 'number'>[],
): Map<string, NoteContext> {
  const fm = new Map(fs.map((f) => [f.id, f.name]));
  const sm = new Map(ss.map((s) => [s.id, { kind: s.kind, number: s.number }]));
  return new Map(
    rows.map((n) => [
      n.id,
      {
        folder: n.folderId ? fm.get(n.folderId) : undefined,
        session: n.sessionId ? sm.get(n.sessionId) : undefined,
      },
    ]),
  );
}

/** Resolves folder names and session kind/number for notes of one project. Reads only what some note needs. */
export async function noteContexts(
  projectId: string,
  rows: NoteRef[],
  src: NoteContextSources = DB_NOTE_SOURCES,
): Promise<Map<string, NoteContext>> {
  const [fs, ss] = await Promise.all([
    rows.some((n) => n.folderId) ? src.folders(projectId) : [],
    rows.some((n) => n.sessionId) ? src.sessions(projectId) : [],
  ]);
  return buildNoteContexts(rows, fs, ss);
}

// The session-note rule (web/desktop): a session's note is its earliest-created note; the id breaks exact ties.
const SESSION_NOTE_ORDER = [asc(notes.createdAt), asc(notes.id)] as const;

/** The raw note taken in a lecture or recitation, if one exists. */
export async function sessionNote(projectId: string, sessionId: string): Promise<Note | undefined> {
  const rows = await db
    .select()
    .from(notes)
    .where(and(eq(notes.projectId, projectId), eq(notes.sessionId, sessionId)))
    .orderBy(...SESSION_NOTE_ORDER)
    .limit(1);
  return rows[0];
}

/** sessionId -> id of that session's note, for every session of the project that has one. */
export async function sessionNoteIds(projectId: string): Promise<Map<string, string>> {
  const rows = await db
    .selectDistinctOn([notes.sessionId], { sessionId: notes.sessionId, id: notes.id })
    .from(notes)
    .where(and(eq(notes.projectId, projectId), isNotNull(notes.sessionId)))
    // DISTINCT ON requires the ORDER BY to start with the distinct column.
    .orderBy(notes.sessionId, ...SESSION_NOTE_ORDER);
  const out = new Map<string, string>();
  for (const r of rows) if (r.sessionId) out.set(r.sessionId, r.id);
  return out;
}

/** A note as Markdown: `# title`, a blank line, the body. */
export const noteMarkdown = (n: Pick<Note, 'title' | 'body'>): string => documentMarkdown(n.title, n.body);
