// @vitest-environment node
// The companion Server Actions against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run session-companions.db.integration
// Every row belongs to a run-unique course and is deleted afterwards; never touches shared singleton rows.
import { randomUUID } from 'node:crypto';
import { MAX_MARKS } from '@quire/shared';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects, sessionCompanions, sessions } from '@/db/schema';
import { putCompanion } from '@/lib/session-companions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/require-session', () => ({ requireSession: async () => 'user-a' }));
vi.mock('@/lib/require-viewer', () => ({
  // An admin sees projects with no owner yet, which is what this file creates.
  requireViewer: async () => ({
    userId: '00000000-0000-4000-8000-0000000000ad',
    role: 'admin',
    via: 'local',
  }),
}));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const ids: string[] = [];

async function newProject(label: string, kind: 'course' | 'research' = 'course') {
  const [p] = await db
    .insert(projects)
    .values({ slug: `comp-${RUN}-${label}`, name: `Companion ${label}`, kind })
    .returning();
  if (!p) throw new Error('no project');
  ids.push(p.id);
  return p;
}
async function newSession(projectId: string, number = 1) {
  const [s] = await db
    .insert(sessions)
    .values({ projectId, kind: 'lecture', number, title: 'Alpha' })
    .returning();
  if (!s) throw new Error('no session');
  return s;
}
const rowOf = async (sessionId: string) => {
  const [r] = await db.select().from(sessionCompanions).where(eq(sessionCompanions.sessionId, sessionId));
  return r;
};
const QS = [
  { q: 'What is a limit?', prediction: true },
  { q: 'Why does it converge?', prediction: false },
  { q: 'Name one example.', prediction: false },
];

describe.skipIf(!run)('companion actions (integration)', () => {
  afterAll(async () => {
    for (const id of ids) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('sets, changes and clears the recording link, recording the actor', async () => {
    const { setRecordingUrlAction } = await import('./session-companions');
    const c = await newProject('url');
    const s = await newSession(c.id);
    expect(await setRecordingUrlAction(c.slug, s.id, ' https://video.example.com/a ')).toEqual({ ok: true });
    expect(await rowOf(s.id)).toMatchObject({
      recordingUrl: 'https://video.example.com/a',
      actorLogin: 'user-a',
    });
    await setRecordingUrlAction(c.slug, s.id, 'https://video.example.com/b');
    expect((await rowOf(s.id))?.recordingUrl).toBe('https://video.example.com/b');
    expect(await setRecordingUrlAction(c.slug, s.id, '  ')).toEqual({ ok: true });
    expect((await rowOf(s.id))?.recordingUrl).toBeNull();
  });

  it('refuses non-https links with no write', async () => {
    const { setRecordingUrlAction } = await import('./session-companions');
    const c = await newProject('bad');
    const s = await newSession(c.id);
    for (const url of ['javascript:alert(1)', 'http://video.example.com/a']) {
      expect(await setRecordingUrlAction(c.slug, s.id, url)).toHaveProperty('error');
    }
    expect(await rowOf(s.id)).toBeUndefined();
  });

  it("refuses a research project and another course's session", async () => {
    const { setRecordingUrlAction, savePreQuestionAnswerAction } = await import('./session-companions');
    const course = await newProject('own');
    const other = await newProject('other');
    const research = await newProject('res', 'research');
    const s = await newSession(course.id);
    const sOther = await newSession(other.id);
    expect(await setRecordingUrlAction(research.slug, s.id, 'https://video.example.com/a')).toEqual({
      error: 'Course not found',
    });
    expect(await setRecordingUrlAction(course.slug, sOther.id, 'https://video.example.com/a')).toEqual({
      error: 'Session not found',
    });
    expect(
      await savePreQuestionAnswerAction(course.slug, sOther.id, { index: 0, q: 'x', answer: 'y' }),
    ).toEqual({ error: 'Session not found' });
    expect(await rowOf(s.id)).toBeUndefined();
    expect(await rowOf(sOther.id)).toBeUndefined();
  });

  it('saves an answer with the actor, clears with an empty string, and leaves other fields alone', async () => {
    const { savePreQuestionAnswerAction } = await import('./session-companions');
    const c = await newProject('ans');
    const s = await newSession(c.id);
    await putCompanion(s.id, { preQuestions: QS, recordingUrl: 'https://video.example.com/a' }, 'system');
    await db
      .update(sessionCompanions)
      .set({ marks: [{ id: randomUUID(), t: 5, cleared: false }] })
      .where(eq(sessionCompanions.sessionId, s.id));
    const before = await rowOf(s.id);
    expect(
      await savePreQuestionAnswerAction(c.slug, s.id, { index: 1, q: QS[1]?.q, answer: 'Because.' }),
    ).toEqual({
      ok: true,
    });
    const after = await rowOf(s.id);
    expect(after?.preQuestions[1]).toEqual({ ...QS[1], answer: 'Because.' });
    expect(after?.preQuestions[0]).toEqual(QS[0]);
    expect(after?.actorLogin).toBe('user-a');
    expect(after?.recordingUrl).toBe('https://video.example.com/a');
    expect(after?.marks).toEqual(before?.marks);
    await savePreQuestionAnswerAction(c.slug, s.id, { index: 1, q: QS[1]?.q, answer: '' });
    expect((await rowOf(s.id))?.preQuestions[1]).toEqual(QS[1]);
  });

  it('refuses a stale question, a bad index and extra keys, with no write; creates no row', async () => {
    const { savePreQuestionAnswerAction } = await import('./session-companions');
    const c = await newProject('stale');
    const s = await newSession(c.id);
    expect(await savePreQuestionAnswerAction(c.slug, s.id, { index: 0, q: 'x', answer: 'y' })).toHaveProperty(
      'error',
    );
    expect(await rowOf(s.id)).toBeUndefined();
    await putCompanion(s.id, { preQuestions: QS }, null);
    expect(await savePreQuestionAnswerAction(c.slug, s.id, { index: 0, q: 'Old text', answer: 'y' })).toEqual(
      {
        error: 'The questions changed; reload the page.',
      },
    );
    expect(await savePreQuestionAnswerAction(c.slug, s.id, { index: 7, q: 'x', answer: 'y' })).toHaveProperty(
      'error',
    );
    expect(
      await savePreQuestionAnswerAction(c.slug, s.id, { index: 0, q: QS[0]?.q, answer: 'y', z: 1 }),
    ).toHaveProperty('error');
    expect((await rowOf(s.id))?.preQuestions).toEqual(QS);
  });

  it('keeps both answers when two indices save concurrently', async () => {
    const { savePreQuestionAnswerAction } = await import('./session-companions');
    const c = await newProject('conc');
    const s = await newSession(c.id);
    await putCompanion(s.id, { preQuestions: QS }, null);
    const results = await Promise.all([
      savePreQuestionAnswerAction(c.slug, s.id, { index: 0, q: QS[0]?.q, answer: 'first' }),
      savePreQuestionAnswerAction(c.slug, s.id, { index: 2, q: QS[2]?.q, answer: 'third' }),
    ]);
    expect(results).toEqual([{ ok: true }, { ok: true }]);
    const pq = (await rowOf(s.id))?.preQuestions;
    expect(pq?.[0]?.answer).toBe('first');
    expect(pq?.[2]?.answer).toBe('third');
  });

  // changeMarkAction
  const markId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('an add returns the list with the mark, and the actor is the caller', async () => {
    const { changeMarkAction } = await import('./session-companions');
    const c = await newProject('mk-add');
    const s = await newSession(c.id);
    vi.mocked(revalidatePath).mockClear();
    const r = await changeMarkAction(c.slug, s.id, { op: 'add', id: markId(1), t: 5, note: 'why?' });
    expect(r).toEqual({ marks: [{ id: markId(1), t: 5, cleared: false, note: 'why?' }] });
    expect((await rowOf(s.id))?.actorLogin).toBe('user-a');
    const done = await changeMarkAction(c.slug, s.id, { op: 'cleared', ids: [markId(1)], cleared: true });
    expect(done.marks?.[0]?.cleared).toBe(true);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a research project, an unknown slug and another course's session, with no row", async () => {
    const { changeMarkAction } = await import('./session-companions');
    const course = await newProject('mk-own');
    const other = await newProject('mk-other');
    const research = await newProject('mk-res', 'research');
    const s = await newSession(course.id);
    const sOther = await newSession(other.id);
    const op = { op: 'add', id: markId(1), t: 5 };
    expect(await changeMarkAction(research.slug, s.id, op)).toEqual({ error: 'Course not found' });
    expect(await changeMarkAction(`nope-${RUN}`, s.id, op)).toEqual({ error: 'Course not found' });
    expect(await changeMarkAction(course.slug, sOther.id, op)).toEqual({ error: 'Session not found' });
    expect(await changeMarkAction(course.slug, 'not-a-uuid', op)).toEqual({ error: 'Session not found' });
    expect(await rowOf(s.id)).toBeUndefined();
    expect(await rowOf(sOther.id)).toBeUndefined();
  });

  it('refuses an op with an extra key or a bad shape, with no row', async () => {
    const { changeMarkAction } = await import('./session-companions');
    const c = await newProject('mk-bad');
    const s = await newSession(c.id);
    for (const op of [
      { op: 'add', id: markId(1), t: 5, extra: true },
      { op: 'delete', id: 'nope' },
      { op: 'cleared', ids: [], cleared: true },
      null,
      'add',
    ]) {
      expect(await changeMarkAction(c.slug, s.id, op)).toEqual({ error: 'Invalid mark change' });
    }
    expect(await rowOf(s.id)).toBeUndefined();
  });

  it('over the cap returns the limit message and keeps the list', async () => {
    const { changeMarkAction } = await import('./session-companions');
    const c = await newProject('mk-cap');
    const s = await newSession(c.id);
    const full = Array.from({ length: MAX_MARKS }, (_, i) => ({ id: markId(i + 1), t: i, cleared: false }));
    await db.insert(sessionCompanions).values({ sessionId: s.id, marks: full });
    const r = await changeMarkAction(c.slug, s.id, { op: 'add', id: markId(999), t: 3 });
    expect(r).toEqual({
      error: 'This session already has 200 marks. Delete some in Clear questions to add more.',
    });
    expect((await rowOf(s.id))?.marks).toEqual(full);
  });
});
