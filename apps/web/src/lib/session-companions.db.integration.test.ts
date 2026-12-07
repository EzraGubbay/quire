// @vitest-environment node
// A session's recording companion against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run session-companions.db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { MAX_MARKS } from '@quire/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { documents, projects, sessionCompanions, sessions } from '@/db/schema';
import {
  CompanionInputError,
  changeMarks,
  companionView,
  documentTitles,
  getCompanion,
  putCompanion,
} from './session-companions';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

afterAll(async () => {
  if (!run) return;
  for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
  await getSql().end();
});

async function newCourse(tag: string) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `companion-${tag}-${RUN}`, name: `Companion ${tag}`, kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}

async function newSession(projectId: string, number = 1) {
  const [s] = await db.insert(sessions).values({ projectId, kind: 'lecture', number, title: '' }).returning();
  if (!s) throw new Error('no session');
  return s;
}

describe.skipIf(!run)('session_companions table (integration)', () => {
  it('a bare insert gets empty lists and a null actor', async () => {
    const p = await newCourse('defaults');
    const s = await newSession(p.id);
    const [row] = await db.insert(sessionCompanions).values({ sessionId: s.id }).returning();
    expect(row).toMatchObject({
      sessionId: s.id,
      recordingUrl: null,
      preQuestions: [],
      chapters: [],
      marks: [],
      actorLogin: null,
    });
  });

  it('refuses a non-https url, an over-long url and a non-array list', async () => {
    const p = await newCourse('checks');
    const s = await newSession(p.id);
    await expect(
      db.execute(
        sql`insert into session_companions (session_id, recording_url) values (${s.id}::uuid, 'http://x')`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        sql`insert into session_companions (session_id, recording_url) values (${s.id}::uuid, ${`https://x/${'a'.repeat(2048)}`})`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        sql`insert into session_companions (session_id, pre_questions) values (${s.id}::uuid, '{}'::jsonb)`,
      ),
    ).rejects.toThrow();
    await expect(
      db.execute(
        sql`insert into session_companions (session_id, marks) values (${s.id}::uuid, '"x"'::jsonb)`,
      ),
    ).rejects.toThrow();
    expect(await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, s.id))).toEqual(
      [],
    );
  });

  it('accepts an https url', async () => {
    const p = await newCourse('https');
    const s = await newSession(p.id);
    const [row] = await db
      .insert(sessionCompanions)
      .values({ sessionId: s.id, recordingUrl: 'https://video.example.com/x' })
      .returning();
    expect(row?.recordingUrl).toBe('https://video.example.com/x');
  });

  it('is deleted with its session', async () => {
    const p = await newCourse('del-session');
    const s = await newSession(p.id);
    await db.insert(sessionCompanions).values({ sessionId: s.id });
    await db.delete(sessions).where(eq(sessions.id, s.id));
    expect(await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, s.id))).toEqual(
      [],
    );
  });

  it('is deleted with its course', async () => {
    const p = await newCourse('del-project');
    const s = await newSession(p.id);
    await db.insert(sessionCompanions).values({ sessionId: s.id });
    await db.delete(projects).where(eq(projects.id, p.id));
    expect(await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, s.id))).toEqual(
      [],
    );
  });
});

describe.skipIf(!run)('session companion reads and writes (integration)', () => {
  const FILE_A = '123e4567-e89b-42d3-a456-426614174000';
  const ch = (start: number, end: number, summary = 'Alpha') => ({
    start,
    end,
    label: 'new-idea' as const,
    action: 'try-first' as const,
    summary,
  });
  const qs = (...texts: string[]) => texts.map((q, i) => ({ q, prediction: i === 0 }));
  const count = async (sessionId: string) =>
    (await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, sessionId))).length;

  it('round-trips a put and a get, and a session without a row reads as undefined', async () => {
    const p = await newCourse('roundtrip');
    const s = await newSession(p.id);
    expect(await getCompanion(s.id)).toBeUndefined();
    const r = await putCompanion(
      s.id,
      {
        recordingUrl: 'https://video.example.com/a',
        preQuestions: qs('A?', 'B?', 'C?'),
        chapters: [ch(0, 60)],
      },
      'user-a',
    );
    expect(r.changed).toEqual(['recordingUrl', 'preQuestions', 'chapters']);
    expect(await getCompanion(s.id)).toMatchObject({
      sessionId: s.id,
      recordingUrl: 'https://video.example.com/a',
      preQuestions: qs('A?', 'B?', 'C?'),
      chapters: [ch(0, 60)],
      marks: [],
      actorLogin: 'user-a',
    });
  });

  it('a put of only chapters keeps the link and the questions; null clears', async () => {
    const p = await newCourse('partial');
    const s = await newSession(p.id);
    await putCompanion(
      s.id,
      { recordingUrl: 'https://video.example.com/a', preQuestions: qs('A?', 'B?', 'C?') },
      null,
    );
    await putCompanion(s.id, { chapters: [ch(5, 10)] }, null);
    expect(await getCompanion(s.id)).toMatchObject({
      recordingUrl: 'https://video.example.com/a',
      preQuestions: qs('A?', 'B?', 'C?'),
      chapters: [ch(5, 10)],
    });
    await putCompanion(s.id, { recordingUrl: null, preQuestions: null, chapters: [] }, null);
    expect(await getCompanion(s.id)).toMatchObject({ recordingUrl: null, preQuestions: [], chapters: [] });
  });

  it('refuses an empty patch', async () => {
    const p = await newCourse('empty');
    const s = await newSession(p.id);
    await expect(putCompanion(s.id, {}, null)).rejects.toThrow(CompanionInputError);
    expect(await count(s.id)).toBe(0);
  });

  it('stores unordered chapters sorted', async () => {
    const p = await newCourse('sorted');
    const s = await newSession(p.id);
    await putCompanion(s.id, { chapters: [ch(100, 200, 'late'), ch(0, 50, 'early')] }, null);
    expect((await getCompanion(s.id))?.chapters.map((c) => c.summary)).toEqual(['early', 'late']);
  });

  it('never touches marks, even when every field is put', async () => {
    const p = await newCourse('marks');
    const s = await newSession(p.id);
    const marks = [{ id: '223e4567-e89b-42d3-a456-426614174001', t: 12, cleared: false }];
    await db.insert(sessionCompanions).values({ sessionId: s.id, marks });
    await putCompanion(
      s.id,
      {
        recordingUrl: 'https://video.example.com/a',
        preQuestions: qs('A?', 'B?', 'C?'),
        chapters: [ch(0, 5)],
      },
      null,
    );
    expect((await getCompanion(s.id))?.marks).toEqual(marks);
  });

  it('carries an answer over a put that changes another question, and counts the dropped ones', async () => {
    const p = await newCourse('answers');
    const s = await newSession(p.id);
    await putCompanion(s.id, { preQuestions: qs('A?', 'B?', 'C?') }, null);
    await db
      .update(sessionCompanions)
      .set({
        preQuestions: [
          { q: 'A?', prediction: true, answer: 'mine' },
          { q: 'B?', prediction: false, answer: 'also' },
          { q: 'C?', prediction: false },
        ],
      })
      .where(eq(sessionCompanions.sessionId, s.id));
    const r = await putCompanion(s.id, { preQuestions: qs('A?', 'B changed?', 'C?') }, null);
    expect(r.answersDropped).toBe(1);
    expect(r.row.preQuestions).toEqual([
      { q: 'A?', prediction: true, answer: 'mine' },
      { q: 'B changed?', prediction: false },
      { q: 'C?', prediction: false },
    ]);
  });

  it('creates no row for an invalid put', async () => {
    const p = await newCourse('invalid');
    const s = await newSession(p.id);
    await expect(putCompanion(s.id, { recordingUrl: 'http://video.example.com' }, null)).rejects.toThrow(
      /recordingUrl: recordingUrl must be an https/,
    );
    await expect(putCompanion(s.id, { chapters: [ch(0, 100), ch(50, 150)] }, null)).rejects.toThrow(
      /chapter at 0:50 starts before the previous chapter ends \(1:40\)/,
    );
    await expect(putCompanion(s.id, { preQuestions: qs('A?', ' ', 'C?') }, null)).rejects.toThrow(
      /preQuestions\[1\]\.q: must not be empty/,
    );
    expect(await count(s.id)).toBe(0);
  });

  it('stores the actor as given, null or a login', async () => {
    const p = await newCourse('actor');
    const s = await newSession(p.id);
    await putCompanion(s.id, { chapters: [ch(0, 5)] }, 'user-a');
    expect((await getCompanion(s.id))?.actorLogin).toBe('user-a');
    await putCompanion(s.id, { chapters: [ch(0, 6)] }, null);
    expect((await getCompanion(s.id))?.actorLogin).toBeNull();
  });

  it('keeps both writes of two concurrent puts of different fields', async () => {
    for (let i = 0; i < 5; i++) {
      const p = await newCourse(`race${i}`);
      const s = await newSession(p.id);
      await Promise.all([
        putCompanion(s.id, { chapters: [ch(0, 5)] }, null),
        putCompanion(s.id, { recordingUrl: 'https://video.example.com/a' }, null),
      ]);
      expect(await getCompanion(s.id)).toMatchObject({
        recordingUrl: 'https://video.example.com/a',
        chapters: [ch(0, 5)],
      });
    }
  });

  it('documentTitles returns this course documents only', async () => {
    const p1 = await newCourse('docs1');
    const p2 = await newCourse('docs2');
    const mk = async (projectId: string, title: string) => {
      const [d] = await db
        .insert(documents)
        .values({
          projectId,
          kind: 'pdf',
          title,
          originalName: `${title}.pdf`,
        })
        .returning();
      if (!d) throw new Error('no document');
      return d;
    };
    const mine = await mk(p1.id, 'Mine');
    const theirs = await mk(p2.id, 'Theirs');
    const titles = await documentTitles(p1.id, [mine.id, theirs.id, FILE_A]);
    expect([...titles.entries()]).toEqual([[mine.id, 'Mine']]);
    expect((await documentTitles(p1.id, [])).size).toBe(0);
  });

  it('companionView: null without a row, titles only for this course, and a deleted ref document is absent', async () => {
    const p1 = await newCourse('view1');
    const p2 = await newCourse('view2');
    const s = await newSession(p1.id);
    expect(await companionView(p1.id, s.id)).toBeNull();
    const mk = async (projectId: string, title: string) => {
      const [d] = await db
        .insert(documents)
        .values({ projectId, kind: 'pdf', title, originalName: `${title}.pdf` })
        .returning();
      if (!d) throw new Error('no document');
      return d;
    };
    const mine = await mk(p1.id, 'Mine');
    const gone = await mk(p1.id, 'Gone');
    const theirs = await mk(p2.id, 'Theirs');
    const withRefs = (fileId: string, page: number) => ({ ...ch(0, 60), refs: [{ fileId, page }] });
    // Stored directly: ref ownership is checked by the MCP layer, and a ref can outlive its document.
    await db.insert(sessionCompanions).values({
      sessionId: s.id,
      recordingUrl: 'https://video.example.com/a',
      chapters: [
        withRefs(mine.id, 2),
        { ...withRefs(gone.id, 1), start: 60, end: 120 },
        { ...withRefs(theirs.id, 1), start: 120, end: 180 },
      ],
    });
    await db.delete(documents).where(eq(documents.id, gone.id));
    const view = await companionView(p1.id, s.id);
    expect(view?.recordingUrl).toBe('https://video.example.com/a');
    expect(view?.chapters).toHaveLength(3);
    expect(view?.refTitles).toEqual({ [mine.id]: 'Mine' });
  });
});

describe.skipIf(!run)('changeMarks (integration)', () => {
  const ch = (start: number, end: number) => ({
    start,
    end,
    label: 'proof' as const,
    action: 'try-first' as const,
    summary: 'Alpha',
  });
  const idN = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const count = async (sessionId: string) => {
    const rows = await db
      .select({ id: sessionCompanions.sessionId })
      .from(sessionCompanions)
      .where(eq(sessionCompanions.sessionId, sessionId))
      .orderBy(sessionCompanions.sessionId);
    return rows.length;
  };

  it('the first add creates the row and stores the actor', async () => {
    const p = await newCourse('marks-first');
    const s = await newSession(p.id);
    const marks = await changeMarks(s.id, { op: 'add', id: idN(1), t: 5, note: ' why? ' }, 'user-a');
    expect(marks).toEqual([{ id: idN(1), t: 5, cleared: false, note: 'why?' }]);
    const row = await getCompanion(s.id);
    expect(row?.marks).toEqual(marks);
    expect(row?.actorLogin).toBe('user-a');
  });

  it('note, cleared and delete on a session without a row create nothing', async () => {
    const p = await newCourse('marks-norow');
    const s = await newSession(p.id);
    expect(await changeMarks(s.id, { op: 'note', id: idN(1), note: 'x' }, 'user-a')).toEqual([]);
    expect(await changeMarks(s.id, { op: 'cleared', ids: [idN(1)], cleared: true }, 'user-a')).toEqual([]);
    expect(await changeMarks(s.id, { op: 'delete', id: idN(1) }, 'user-a')).toEqual([]);
    expect(await count(s.id)).toBe(0);
  });

  it('a retried add with the same id leaves one mark', async () => {
    const p = await newCourse('marks-retry');
    const s = await newSession(p.id);
    await changeMarks(s.id, { op: 'add', id: idN(1), t: 5 }, 'user-a');
    const again = await changeMarks(s.id, { op: 'add', id: idN(1), t: 5 }, 'user-a');
    expect(again).toHaveLength(1);
  });

  it('note, cleared and delete change the stored list', async () => {
    const p = await newCourse('marks-ops');
    const s = await newSession(p.id);
    await changeMarks(s.id, { op: 'add', id: idN(1), t: 5 }, 'user-a');
    await changeMarks(s.id, { op: 'add', id: idN(2), t: 9 }, 'user-a');
    await changeMarks(s.id, { op: 'note', id: idN(2), note: 'hm' }, 'user-b');
    await changeMarks(s.id, { op: 'cleared', ids: [idN(1)], cleared: true }, 'user-a');
    expect((await getCompanion(s.id))?.marks).toEqual([
      { id: idN(1), t: 5, cleared: true },
      { id: idN(2), t: 9, cleared: false, note: 'hm' },
    ]);
    expect((await getCompanion(s.id))?.actorLogin).toBe('user-a');
    expect(await changeMarks(s.id, { op: 'delete', id: idN(1) }, 'user-a')).toEqual([
      { id: idN(2), t: 9, cleared: false, note: 'hm' },
    ]);
  });

  it('five concurrent adds all land, sorted (the row lock)', async () => {
    const p = await newCourse('marks-lock');
    const s = await newSession(p.id);
    await Promise.all(
      [50, 10, 40, 20, 30].map((t, i) => changeMarks(s.id, { op: 'add', id: idN(i + 1), t }, 'user-a')),
    );
    const marks = (await getCompanion(s.id))?.marks as { t: number }[];
    expect(marks.map((m) => m.t)).toEqual([10, 20, 30, 40, 50]);
  });

  it('leaves the recording link, questions and chapters unchanged, and a later put keeps the marks', async () => {
    const p = await newCourse('marks-other');
    const s = await newSession(p.id);
    await putCompanion(
      s.id,
      {
        recordingUrl: 'https://video.example.com/a',
        preQuestions: [
          { q: 'One?', prediction: true },
          { q: 'Two?', prediction: false },
          { q: 'Three?', prediction: false },
        ],
        chapters: [ch(0, 60)],
      },
      'user-a',
    );
    const before = await getCompanion(s.id);
    await changeMarks(s.id, { op: 'add', id: idN(1), t: 5 }, 'user-b');
    const after = await getCompanion(s.id);
    expect(after?.recordingUrl).toBe(before?.recordingUrl);
    expect(after?.preQuestions).toEqual(before?.preQuestions);
    expect(after?.chapters).toEqual(before?.chapters);
    await putCompanion(s.id, { recordingUrl: 'https://video.example.com/b' }, 'user-a');
    expect((await getCompanion(s.id))?.marks).toHaveLength(1);
  });

  it('at 200 marks an add throws CompanionInputError and the stored list is unchanged', async () => {
    const p = await newCourse('marks-cap');
    const s = await newSession(p.id);
    const full = Array.from({ length: MAX_MARKS }, (_, i) => ({ id: idN(i + 1), t: i, cleared: false }));
    await db.insert(sessionCompanions).values({ sessionId: s.id, marks: full });
    await expect(changeMarks(s.id, { op: 'add', id: idN(999), t: 3 }, 'user-a')).rejects.toThrow(
      CompanionInputError,
    );
    expect((await getCompanion(s.id))?.marks).toEqual(full);
    // A change that does not add still works at the cap.
    expect(await changeMarks(s.id, { op: 'delete', id: idN(1) }, 'user-a')).toHaveLength(MAX_MARKS - 1);
  });

  it('a first add refused by validation rolls the new row back', async () => {
    const p = await newCourse('marks-rollback');
    const s = await newSession(p.id);
    await expect(
      changeMarks(s.id, { op: 'add', id: idN(1), t: 5, note: 'x'.repeat(201) }, 'user-a'),
    ).rejects.toThrow(CompanionInputError);
    expect(await count(s.id)).toBe(0);
  });
});
