import type { LearnedThrough, SessionKind } from '@quire/shared';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { checkAttach } from '@/core/sessions/attach';
import { parseSessionName } from '@/core/sessions/naming';
import { isSessionNumberConflict } from '@/core/sessions/unique';
import { db } from '@/db/client';
import { type Document, documents, type Session, sessions } from '@/db/schema';
import { getProjectById, projectMeta } from '@/lib/projects';

export interface SessionWithDocuments extends Session {
  documents: Document[];
}

export async function listSessions(projectId: string, kind?: SessionKind): Promise<Session[]> {
  return db
    .select()
    .from(sessions)
    .where(
      kind
        ? and(eq(sessions.projectId, projectId), eq(sessions.kind, kind))
        : eq(sessions.projectId, projectId),
    )
    .orderBy(asc(sessions.kind), asc(sessions.number), asc(sessions.createdAt));
}

export async function listSessionsWithDocuments(
  projectId: string,
  kind: SessionKind,
): Promise<SessionWithDocuments[]> {
  const rows = await listSessions(projectId, kind);
  if (rows.length === 0) return [];
  const docs = await db
    .select()
    .from(documents)
    .where(
      inArray(
        documents.sessionId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(documents.createdAt));
  const byId = new Map<string, Document[]>();
  for (const d of docs) {
    if (!d.sessionId) continue;
    const list = byId.get(d.sessionId) ?? [];
    list.push(d);
    byId.set(d.sessionId, list);
  }
  return rows.map((r) => ({ ...r, documents: byId.get(r.id) ?? [] }));
}

export async function getSession(projectId: string, id: string): Promise<SessionWithDocuments | undefined> {
  const [row] = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.projectId, projectId), eq(sessions.id, id)))
    .limit(1);
  if (!row) return undefined;
  const docs = await db
    .select()
    .from(documents)
    .where(eq(documents.sessionId, id))
    .orderBy(asc(documents.createdAt));
  return { ...row, documents: docs };
}

/** The most recent lecture by number, for the overview. */
export async function latestSession(
  projectId: string,
  kind: SessionKind = 'lecture',
): Promise<Session | undefined> {
  const [row] = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.projectId, projectId), eq(sessions.kind, kind)))
    .orderBy(desc(sessions.number), desc(sessions.createdAt))
    .limit(1);
  return row;
}

/** Whether a session counts as learned under the marker. An unset marker for its kind means every session does. */
export const isLearned = (s: Pick<Session, 'kind' | 'number'>, marker: LearnedThrough): boolean => {
  const through = marker[s.kind];
  return through === null || s.number <= through;
};

/** The sessions the student has learned: number <= marker per kind; an unset marker means all of that kind. */
export async function learnedSessions(projectId: string): Promise<Session[]> {
  const project = await getProjectById(projectId);
  if (!project) return [];
  const marker = projectMeta(project).learnedThrough;
  return (await listSessions(projectId)).filter((s) => isLearned(s, marker));
}

export async function nextNumber(projectId: string, kind: SessionKind): Promise<number> {
  const [row] = await db
    .select({ max: sql<number | null>`max(${sessions.number})` })
    .from(sessions)
    .where(and(eq(sessions.projectId, projectId), eq(sessions.kind, kind)));
  return (row?.max ?? 0) + 1;
}

/** Inserts tried before an auto-numbered create gives up on finding a free number. */
const NUMBER_ATTEMPTS = 3;

export async function createSession(
  projectId: string,
  input: { kind: SessionKind; number?: number; title: string; date?: string | null },
): Promise<Session> {
  for (let attempt = 1; ; attempt++) {
    const number = input.number ?? (await nextNumber(projectId, input.kind));
    try {
      const [row] = await db
        .insert(sessions)
        .values({ projectId, kind: input.kind, number, title: input.title, date: input.date ?? null })
        .returning();
      if (!row) throw new Error('insert returned no row');
      return row;
    } catch (err) {
      if (!isSessionNumberConflict(err)) throw err;
      // A number the caller asked for is never swapped for another one.
      if (input.number !== undefined || attempt === NUMBER_ATTEMPTS)
        throw new SessionNumberTakenError(input.kind, number);
    }
  }
}

export async function updateSession(
  projectId: string,
  id: string,
  patch: Partial<Pick<Session, 'number' | 'title' | 'date'>>,
): Promise<void> {
  const row = and(eq(sessions.projectId, projectId), eq(sessions.id, id));
  try {
    await db
      .update(sessions)
      .set({ ...patch, updatedAt: new Date() })
      .where(row);
  } catch (err) {
    if (!isSessionNumberConflict(err)) throw err;
    const [current] = await db
      .select({ kind: sessions.kind, number: sessions.number })
      .from(sessions)
      .where(row);
    if (!current) throw err;
    throw new SessionNumberTakenError(current.kind, patch.number ?? current.number);
  }
}

/** Deletes the session; its documents stay in the course (session_id becomes null). */
export async function deleteSession(projectId: string, id: string): Promise<void> {
  await db.delete(sessions).where(and(eq(sessions.projectId, projectId), eq(sessions.id, id)));
}

export async function attachDocumentToSession(
  projectId: string,
  documentId: string,
  sessionId: string | null,
) {
  await db
    .update(documents)
    .set({ sessionId, updatedAt: new Date() })
    .where(and(eq(documents.projectId, projectId), eq(documents.id, documentId)));
}

export const SESSION_LABEL: Record<SessionKind, { one: string; many: string }> = {
  lecture: { one: 'Lecture', many: 'Lectures' },
  recitation: { one: 'Recitation', many: 'Recitations' },
};

/** The course already has a session of this kind with this number. The message is shown to the user. */
export class SessionNumberTakenError extends Error {
  constructor(
    readonly kind: SessionKind,
    readonly number: number,
  ) {
    super(`${SESSION_LABEL[kind].one} ${number} already exists.`);
    this.name = 'SessionNumberTakenError';
  }
}

/** "Lecture 2 — SIMD" style display title. */
export const sessionTitle = (s: Pick<Session, 'kind' | 'number' | 'title'>): string =>
  `${SESSION_LABEL[s.kind].one} ${s.number}${s.title ? ` — ${s.title}` : ''}`;

export interface ParsedSessionName {
  kind?: SessionKind;
  number?: number;
  title: string;
}

// `\b` is ASCII-only in JS, so Hebrew words need an explicit "followed by a separator or the end" check.
const END = '(?=[\\s\\d\\-–—:._#]|$)';
const KIND_WORDS: [RegExp, SessionKind][] = [
  [new RegExp(`^(lecture|lec|lect|הרצאה)${END}`, 'i'), 'lecture'],
  [new RegExp(`^(recitation|rec|tutorial|tut|tirgul|exercise|ex|תרגול|תרגיל)${END}`, 'i'), 'recitation'],
];

/**
 * "Lecture 2 - SIMD - A 2027.pptx" → { kind: lecture, number: 2, title: "SIMD" }.
 * Strips the extension, a leading kind word, the number and separators, and a trailing "A 2027"-style term.
 */
export function parseSessionFilename(fileName: string): ParsedSessionName {
  let s = fileName
    .replace(/\.[A-Za-z0-9]{1,5}$/, '')
    .replace(/[_]+/g, ' ')
    .trim();
  let kind: SessionKind | undefined;
  for (const [re, k] of KIND_WORDS) {
    if (re.test(s)) {
      kind = k;
      s = s.replace(re, '').trim();
      break;
    }
  }
  let number: number | undefined;
  const m = s.match(/^[\s\-–—:.#]*(\d{1,3})\b/);
  if (m?.[1]) {
    number = Number(m[1]);
    s = s.slice(m[0].length);
  }
  // Trailing semester marker: "- A 2027", "(B 2026)", "Spring 2027", "2027A".
  s = s
    .replace(
      /[\s\-–—(]*(?:[AB]\s*\d{4}|\d{4}\s*[AB]|(?:spring|fall|autumn|winter|summer)\s*\d{4}|סמסטר\s*[אב]?\s*\d{4}?)\)?\s*$/i,
      '',
    )
    .trim();
  s = s.replace(/^[\s\-–—:.]+|[\s\-–—:.]+$/g, '').trim();
  return { kind, number, title: s };
}

/**
 * Session number/title from a deck file name: the v2 parser when it finds a number bound to a kind word, else the
 * legacy parser (keeps "07 Memory models.pdf" → 7 and "Course overview.pdf" → no number working).
 */
export function sessionFromFileName(fileName: string): ParsedSessionName {
  const v2 = parseSessionName(fileName);
  if (v2?.number !== undefined) return { kind: v2.kind, number: v2.number, title: v2.title };
  return parseSessionFilename(fileName);
}

/** A non-blocking warning when a file's name points at a different session than the one it is attached to. */
export function attachWarning(
  session: Pick<Session, 'kind' | 'number'>,
  fileName: string,
): string | undefined {
  const r = checkAttach(session, fileName);
  if (r.ok) return undefined;
  const named = `${SESSION_LABEL[r.fileKind ?? r.sessionKind].one} ${r.fileNumber}`;
  return `"${fileName}" looks like ${named}, but it is attached to ${SESSION_LABEL[r.sessionKind].one} ${r.sessionNumber}.`;
}
