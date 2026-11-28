// @vitest-environment node
// Note context and session-note mapping against a real, migrated Postgres. Opt-in, like the other db.integration tests:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run notes-context.db.integration
// Every row belongs to run-unique projects and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { noteContexts } from '@/app/api/mobile/v1/courses/[course]/notes/context';
import { sessionNoteIds } from '@/core/notes/context';
import { db, getSql } from '@/db/client';
import { folders, type Note, notes, projects, sessions } from '@/db/schema';
import { sessionNote } from '@/lib/notes';
import { loadCourseSessions } from './courses';
import { toNoteSummary } from './notes';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newCourse(label: string) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `note-ctx-${RUN}-${label}`, name: `Note ctx ${label}`, kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}
async function newSession(projectId: string, kind: 'lecture' | 'recitation', number: number) {
  const [s] = await db
    .insert(sessions)
    .values({ projectId, kind, number, title: `${kind} ${number}` })
    .returning();
  if (!s) throw new Error('no session');
  return s;
}
async function newFolder(projectId: string, scope: 'notes' | 'documents', name: string) {
  const [f] = await db.insert(folders).values({ projectId, scope, name }).returning();
  if (!f) throw new Error('no folder');
  return f;
}
async function newNote(projectId: string, slug: string, extra: Partial<typeof notes.$inferInsert> = {}) {
  const [n] = await db
    .insert(notes)
    .values({ projectId, title: slug, slug, body: `body ${slug}`, ...extra })
    .returning();
  if (!n) throw new Error('no note');
  return n;
}

const T0 = new Date('2026-01-01T10:00:00.000Z');
const at = (s: number) => new Date(T0.getTime() + s * 1000);

describe.skipIf(!run)('note context and session-note mapping (integration)', () => {
  afterAll(async () => {
    if (projectIds.length) await db.delete(projects).where(inArray(projects.id, projectIds));
    await getSql().end();
  });

  it('maps folders, sessions and the earliest-created note per session', async () => {
    const A = await newCourse('a');
    const B = await newCourse('b');
    const raw = await newFolder(A.id, 'notes', 'Raw');
    const l1 = await newSession(A.id, 'lecture', 1);
    const l2 = await newSession(A.id, 'lecture', 2);
    const r1 = await newSession(A.id, 'recitation', 1);
    const lb = await newSession(B.id, 'lecture', 1);

    // Earliest-created (noteA) is NOT the most recently updated: that pins the rule.
    const noteA = await newNote(A.id, 'a', {
      sessionId: l1.id,
      folderId: raw.id,
      createdAt: at(0),
      updatedAt: at(10),
    });
    const noteB = await newNote(A.id, 'b', { sessionId: l1.id, createdAt: at(5), updatedAt: at(6) });
    const noteL2 = await newNote(A.id, 'l2', { sessionId: l2.id, createdAt: at(1), updatedAt: at(1) });
    const loose = await newNote(A.id, 'loose', { folderId: raw.id });
    // A note pointing at a documents-scope folder (invalid data) gets no folder context.
    const slides = await newFolder(A.id, 'documents', 'Slides');
    const stray = await newNote(A.id, 'stray', { folderId: slides.id });
    const noteOther = await newNote(B.id, 'other', { sessionId: lb.id });

    const rows: Note[] = [noteA, noteB, noteL2, loose, stray];
    const ctx = await noteContexts(A.id, rows);
    expect(ctx.get(noteA.id)).toEqual({ folder: 'Raw', session: { kind: 'lecture', number: 1 } });
    expect(ctx.get(noteB.id)).toEqual({ folder: undefined, session: { kind: 'lecture', number: 1 } });
    expect(ctx.get(noteL2.id)).toEqual({ folder: undefined, session: { kind: 'lecture', number: 2 } });
    expect(ctx.get(loose.id)).toEqual({ folder: 'Raw', session: undefined });
    expect(ctx.get(stray.id)).toEqual({ folder: undefined, session: undefined });
    expect(Object.keys(ctx.get(noteA.id)?.session ?? {}).sort()).toEqual(['kind', 'number']);

    expect((await sessionNote(A.id, l1.id))?.id).toBe(noteA.id);
    expect((await sessionNote(A.id, r1.id))?.id).toBeUndefined();

    // The bulk query agrees with the single-session query, and stays inside the project.
    const ids = await sessionNoteIds(A.id);
    for (const s of [l1, l2, r1]) expect(ids.get(s.id)).toBe((await sessionNote(A.id, s.id))?.id);
    expect(ids.has(lb.id)).toBe(false);

    expect(await loadCourseSessions(A.slug)).toEqual([
      expect.objectContaining({ kind: 'lecture', number: 1, noteId: noteA.id }),
      expect.objectContaining({ kind: 'lecture', number: 2, noteId: noteL2.id }),
      expect.objectContaining({ kind: 'recitation', number: 1, noteId: null }),
    ]);
    expect(await loadCourseSessions(B.slug)).toEqual([
      expect.objectContaining({ kind: 'lecture', number: 1, noteId: noteOther.id }),
    ]);

    expect(JSON.parse(JSON.stringify(toNoteSummary(noteA, ctx.get(noteA.id))))).toMatchObject({
      id: noteA.id,
      title: 'a',
      folder: 'Raw',
      session: { kind: 'lecture', number: 1 },
    });
  });
});
