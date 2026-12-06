// @vitest-environment node
// The quick-test MCP data functions against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every project is run-unique with synthetic names and is deleted afterwards (cascade). No settings writes, so
// this runs in the parallel lane.
import { randomUUID } from 'node:crypto';
import { CLASSIFY_CHOICES } from '@quire/shared';
import { asc, eq, like, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects, sessions, testAnswers, testQuestions, testSubmissions, tests } from '@/db/schema';
import { saveDraftAnswer } from '@/lib/test-submissions';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/server', () => ({ after: (fn: () => void) => fn() }));
vi.mock('@/lib/ai/tests', () => ({ runReread: vi.fn(async () => {}) }));

const { createQuickTest, getTestSubmission, postTestFeedback } = await import('./quick-tests');
const { runReread } = await import('@/lib/ai/tests');
const { submitQuickTest } = await import('@/lib/test-submissions');

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);

type Meta = Record<string, unknown>;
async function seedProject(suffix: string, kind: 'course' | 'research', meta: Meta = {}) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `l5a-${RUN}-${suffix}`, name: `L5a ${suffix}`, kind, meta })
    .returning();
  return p!;
}
async function seedSession(projectId: string, kind: 'lecture' | 'recitation', number: number) {
  const [s] = await db
    .insert(sessions)
    .values({ projectId, kind, number, title: `${kind} ${number}` })
    .returning();
  return s!;
}
const testCount = async (projectId: string) =>
  (await db.select({ n: sql<number>`count(*)::int` }).from(tests).where(eq(tests.projectId, projectId)))[0]!
    .n;

// Projects cascade to tests, questions, submissions and answers. Chat-mode submits enqueue no job.
afterAll(async () => {
  await db.delete(projects).where(like(projects.slug, `l5a-${RUN}-%`));
  await getSql().end({ timeout: 5 });
});

const recall = {
  type: 'recall' as const,
  prompt: 'Define the thing',
  modelAnswer: 'It is the thing',
  concept: 'thing',
};
const classify = { type: 'classify' as const, prompt: 'A claim', modelAnswer: 'True, by the lemma' };

describe.skipIf(!run)('create_test data function (integration)', () => {
  let inApp: Awaited<ReturnType<typeof seedProject>>;
  let chat: Awaited<ReturnType<typeof seedProject>>;
  let research: Awaited<ReturnType<typeof seedProject>>;
  let lec1: Awaited<ReturnType<typeof seedSession>>;
  let rec1: Awaited<ReturnType<typeof seedSession>>;

  beforeAll(async () => {
    inApp = await seedProject('inapp', 'course', {
      type: 'mixed',
      learnedThrough: { lecture: 1, recitation: null },
    });
    chat = await seedProject('chat', 'course', {
      type: 'theoretical',
      gradingMode: 'chat',
      classifyFormat: 'design',
      learnedThrough: { lecture: null, recitation: null },
    });
    research = await seedProject('research', 'research');
    lec1 = await seedSession(inApp.id, 'lecture', 1);
    await seedSession(inApp.id, 'lecture', 2);
    rec1 = await seedSession(inApp.id, 'recitation', 1);
  });

  it('creates a ready quick test with numbered questions and the course grading mode', async () => {
    const res = await createQuickTest({
      course: inApp.slug,
      title: 'Synthetic quick test',
      sessionNumbers: [1],
      recitationNumbers: [1],
      questions: [recall, classify, recall],
    });
    expect(res.status).toBe('ready');
    expect(res.gradingMode).toBe('in-app');
    expect(res.sessions).toEqual([
      { kind: 'lecture', number: 1, title: 'lecture 1' },
      { kind: 'recitation', number: 1, title: 'recitation 1' },
    ]);
    const [row] = await db.select().from(tests).where(eq(tests.id, res.testId));
    expect(row).toMatchObject({
      projectId: inApp.id,
      kind: 'weekly',
      format: 'quick',
      status: 'ready',
      gradingMode: 'in-app',
      model: null,
      title: 'Synthetic quick test',
    });
    expect([...(row?.sessionIds ?? [])].sort()).toEqual([lec1.id, rec1.id].sort());
    const qs = await db
      .select()
      .from(testQuestions)
      .where(eq(testQuestions.testId, res.testId))
      .orderBy(asc(testQuestions.n));
    expect(qs.map((q) => q.n)).toEqual([1, 2, 3]);
    expect(qs.map((q) => q.type)).toEqual(['recall', 'classify', 'recall']);
    expect(qs.map((q) => q.points)).toEqual([1, 1, 1]);
    expect(qs[0]?.concept).toBe('thing');
  });

  it('copies grading mode chat from the course and may cover no sessions', async () => {
    const res = await createQuickTest({ course: chat.slug, title: 'Chat test', questions: [classify] });
    expect(res.gradingMode).toBe('chat');
    expect(res.classifyFormat).toBe('design');
    const [row] = await db.select().from(tests).where(eq(tests.id, res.testId));
    expect(row?.gradingMode).toBe('chat');
    expect(row?.sessionIds).toEqual([]);
  });

  it('stores classify choices from the course format even when others were sent', async () => {
    const res = await createQuickTest({
      course: inApp.slug,
      title: 'Choices',
      questions: [
        { ...recall, choices: ['a', 'b'] },
        { ...classify, choices: ['Yes', 'No', 'Maybe'] },
      ],
    });
    const qs = await db
      .select()
      .from(testQuestions)
      .where(eq(testQuestions.testId, res.testId))
      .orderBy(asc(testQuestions.n));
    expect(qs[0]?.choices).toBeNull();
    expect(qs[1]?.choices).toEqual([...(CLASSIFY_CHOICES['true-false-reason'] ?? [])]);
    expect(res.questions[1]?.choices).toEqual(qs[1]?.choices);
    expect(res.notice).toMatch(/replaced by the course's classify format/);
  });

  it('writes no test when a session number is unknown or not learned', async () => {
    const before = await testCount(inApp.id);
    await expect(
      createQuickTest({ course: inApp.slug, title: 'x', sessionNumbers: [2], questions: [recall] }),
    ).rejects.toThrow(/past the learned-through marker/);
    await expect(
      createQuickTest({ course: inApp.slug, title: 'x', sessionNumbers: [9], questions: [recall] }),
    ).rejects.toThrow('No lecture 9');
    expect(await testCount(inApp.id)).toBe(before);
  });

  it('refuses a research project like a missing course', async () => {
    const before = await testCount(research.id);
    await expect(createQuickTest({ course: research.slug, title: 'x', questions: [recall] })).rejects.toThrow(
      `No course found for "${research.slug}"`,
    );
    await expect(createQuickTest({ course: research.id, title: 'x', questions: [recall] })).rejects.toThrow(
      'No course found',
    );
    expect(await testCount(research.id)).toBe(before);
  });
});

const login = `user-a-${RUN}`;

describe.skipIf(!run)('get_test_submission data function (integration)', () => {
  let course: Awaited<ReturnType<typeof seedProject>>;
  let otherCourse: Awaited<ReturnType<typeof seedProject>>;
  let research: Awaited<ReturnType<typeof seedProject>>;

  beforeAll(async () => {
    course = await seedProject('get-chat', 'course', { type: 'mixed', gradingMode: 'chat' });
    otherCourse = await seedProject('get-other', 'course', { type: 'mixed', gradingMode: 'chat' });
    research = await seedProject('get-research', 'research');
  });

  const makeTest = (slug: string, title: string) =>
    createQuickTest({ course: slug, title, questions: [recall, classify] });

  async function submit(testId: string, projectId: string, answers: string[]) {
    const qs = await db
      .select()
      .from(testQuestions)
      .where(eq(testQuestions.testId, testId))
      .orderBy(asc(testQuestions.n));
    await submitQuickTest({
      projectId,
      testId,
      login,
      answers: qs.map((q, i) => ({
        questionId: q.id,
        answer: answers[i] ?? '',
        choice: q.type === 'classify' ? 'True' : null,
      })),
    });
  }

  it('errors when nothing waits for chat grading', async () => {
    await expect(getTestSubmission({ course: course.slug })).rejects.toThrow(/Nothing to grade/);
  });

  it('errors for a draft that was autosaved but not submitted', async () => {
    const t = await makeTest(course.slug, 'Draft');
    const [q] = await db
      .select()
      .from(testQuestions)
      .where(eq(testQuestions.testId, t.testId))
      .orderBy(asc(testQuestions.n));
    await saveDraftAnswer({
      projectId: course.id,
      testId: t.testId,
      login,
      answer: { questionId: q!.id, answer: 'half done', choice: null },
    });
    await expect(getTestSubmission({ course: course.slug, testId: t.testId })).rejects.toThrow(
      'has not been submitted yet',
    );
    await expect(getTestSubmission({ course: course.slug })).rejects.toThrow(/Nothing to grade/);
  });

  it('returns prompts, choices, model answers and the student answers of a chat submission', async () => {
    const t = await makeTest(course.slug, 'Chat one');
    await submit(t.testId, course.id, ['my recall answer', 'because of the lemma']);
    const res = await getTestSubmission({ course: course.slug, testId: t.testId });
    expect(res).toMatchObject({
      testId: t.testId,
      title: 'Chat one',
      gradingStatus: 'chat',
      othersWaiting: [],
    });
    expect(res.questions).toEqual([
      {
        n: 1,
        type: 'recall',
        prompt: 'Define the thing',
        choices: null,
        modelAnswer: 'It is the thing',
        concept: 'thing',
        answer: 'my recall answer',
        choice: null,
      },
      {
        n: 2,
        type: 'classify',
        prompt: 'A claim',
        choices: [...(CLASSIFY_CHOICES['true-false-reason'] ?? [])],
        modelAnswer: 'True, by the lemma',
        concept: '',
        answer: 'because of the lemma',
        choice: 'True',
      },
    ]);
  });

  it('returns the latest chat submission with the earlier one in othersWaiting', async () => {
    const own = await seedProject('get-two', 'course', { type: 'mixed', gradingMode: 'chat' });
    const first = await makeTest(own.slug, 'First');
    const second = await makeTest(own.slug, 'Second');
    await submit(first.testId, own.id, ['a', 'b']);
    await submit(second.testId, own.id, ['c', 'd']);
    // Make the order independent of clock resolution.
    await db
      .update(testSubmissions)
      .set({ submittedAt: new Date(Date.now() - 60_000) })
      .where(eq(testSubmissions.testId, first.testId));
    const res = await getTestSubmission({ course: own.slug });
    expect(res.testId).toBe(second.testId);
    expect(res.othersWaiting.map((o) => ({ testId: o.testId, title: o.title }))).toEqual([
      { testId: first.testId, title: 'First' },
    ]);
  });

  it('refuses in-app statuses without taking them over', async () => {
    for (const status of ['queued', 'grading', 'failed'] as const) {
      const t = await makeTest(course.slug, `Status ${status}`);
      await db
        .insert(testSubmissions)
        .values({ testId: t.testId, submittedAt: new Date(), gradingStatus: status });
      await expect(getTestSubmission({ course: course.slug, testId: t.testId })).rejects.toThrow(
        status === 'failed' ? /use Retry/ : /graded in Quire/,
      );
    }
  });

  it('refuses a done submission as already graded', async () => {
    const t = await makeTest(course.slug, 'Done');
    await db
      .insert(testSubmissions)
      .values({ testId: t.testId, submittedAt: new Date(), gradingStatus: 'done' });
    await expect(getTestSubmission({ course: course.slug, testId: t.testId })).rejects.toThrow(
      'already graded',
    );
  });

  it('refuses a paper test and a test of another course', async () => {
    const [paper] = await db
      .insert(tests)
      .values({ projectId: course.id, kind: 'weekly', status: 'ready', title: 'Paper', format: 'paper' })
      .returning();
    await expect(getTestSubmission({ course: course.slug, testId: paper!.id })).rejects.toThrow('paper test');
    const foreign = await makeTest(otherCourse.slug, 'Foreign');
    await expect(getTestSubmission({ course: course.slug, testId: foreign.testId })).rejects.toThrow(
      `No test ${foreign.testId} in course "${course.slug}".`,
    );
  });

  it('refuses a research slug like a missing course', async () => {
    await expect(getTestSubmission({ course: research.slug })).rejects.toThrow('No course found');
  });
});

describe.skipIf(!run)('post_test_feedback data function (integration)', () => {
  let course: Awaited<ReturnType<typeof seedProject>>;
  let research: Awaited<ReturnType<typeof seedProject>>;

  beforeAll(async () => {
    course = await seedProject('post-chat', 'course', { type: 'mixed', gradingMode: 'chat' });
    research = await seedProject('post-research', 'research');
  });

  async function waitingTest(title: string) {
    const t = await createQuickTest({ course: course.slug, title, questions: [recall, classify] });
    const qs = await db
      .select()
      .from(testQuestions)
      .where(eq(testQuestions.testId, t.testId))
      .orderBy(asc(testQuestions.n));
    await submitQuickTest({
      projectId: course.id,
      testId: t.testId,
      login,
      answers: qs.map((q) => ({
        questionId: q.id,
        answer: `answer ${q.n}`,
        choice: q.type === 'classify' ? 'True' : null,
      })),
    });
    return { testId: t.testId, qs };
  }
  const feedback = [
    { n: 1, verdict: 'correct' as const, score: 5, comment: 'Well done.', fix: '' },
    { n: 2, verdict: 'partial' as const, score: 2, comment: 'Justify the choice.', fix: 'Cite the lemma.' },
  ];
  const answersOf = async (testId: string) =>
    db
      .select({
        n: testQuestions.n,
        verdict: testAnswers.verdict,
        score: testAnswers.score,
        comment: testAnswers.comment,
        fix: testAnswers.fix,
        result: testQuestions.result,
      })
      .from(testAnswers)
      .innerJoin(testQuestions, eq(testQuestions.id, testAnswers.questionId))
      .where(eq(testQuestions.testId, testId))
      .orderBy(asc(testQuestions.n));
  const submissionOf = async (testId: string) =>
    (await db.select().from(testSubmissions).where(eq(testSubmissions.testId, testId)))[0]!;

  it('lands the feedback like in-app grading and schedules the re-read once', async () => {
    const { testId } = await waitingTest('Post ok');
    vi.mocked(runReread).mockClear();
    const res = await postTestFeedback({ course: course.slug, testId, overall: 'Solid start.', feedback });
    expect(res).toMatchObject({
      gradingStatus: 'done',
      score: 7,
      max: 10,
      results: [
        { n: 1, verdict: 'correct', score: 5, result: 'pass' },
        { n: 2, verdict: 'partial', score: 2, result: 'partial' },
      ],
    });
    expect(await answersOf(testId)).toEqual([
      { n: 1, verdict: 'correct', score: 5, comment: 'Well done.', fix: '', result: 'pass' },
      {
        n: 2,
        verdict: 'partial',
        score: 2,
        comment: 'Justify the choice.',
        fix: 'Cite the lemma.',
        result: 'partial',
      },
    ]);
    const sub = await submissionOf(testId);
    expect(sub).toMatchObject({ gradingStatus: 'done', overall: 'Solid start.' });
    expect(sub.gradedAt).toBeInstanceOf(Date);
    const [t] = await db.select().from(tests).where(eq(tests.id, testId));
    expect(t?.status).toBe('marked');
    expect(t?.markedAt).toBeInstanceOf(Date);
    expect(runReread).toHaveBeenCalledTimes(1);
    expect(runReread).toHaveBeenCalledWith(course.id, testId);
  });

  it('writes nothing when the feedback does not cover every question', async () => {
    const { testId } = await waitingTest('Post mismatch');
    vi.mocked(runReread).mockClear();
    await expect(
      postTestFeedback({ course: course.slug, testId, overall: '', feedback: [feedback[0]!] }),
    ).rejects.toThrow('Missing: 2.');
    expect((await submissionOf(testId)).gradingStatus).toBe('chat');
    expect((await answersOf(testId)).every((a) => a.verdict === null && a.result === null)).toBe(true);
    expect(runReread).not.toHaveBeenCalled();
  });

  it('refuses a second post and keeps the first grading time', async () => {
    const { testId } = await waitingTest('Post twice');
    await postTestFeedback({ course: course.slug, testId, overall: 'First.', feedback });
    const gradedAt = (await submissionOf(testId)).gradedAt;
    await expect(
      postTestFeedback({ course: course.slug, testId, overall: 'Second.', feedback }),
    ).rejects.toThrow('already graded');
    const sub = await submissionOf(testId);
    expect(sub.gradedAt).toEqual(gradedAt);
    expect(sub.overall).toBe('First.');
  });

  it('lets exactly one of two concurrent posts succeed', async () => {
    const { testId } = await waitingTest('Post race');
    const results = await Promise.allSettled([
      postTestFeedback({ course: course.slug, testId, overall: 'A', feedback }),
      postTestFeedback({ course: course.slug, testId, overall: 'B', feedback }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(String(lost.reason)).toMatch(/already graded/);
  });

  it('refuses a queued submission without writing', async () => {
    const t = await createQuickTest({
      course: course.slug,
      title: 'Post queued',
      questions: [recall, classify],
    });
    await db
      .insert(testSubmissions)
      .values({ testId: t.testId, submittedAt: new Date(), gradingStatus: 'queued' });
    await expect(
      postTestFeedback({ course: course.slug, testId: t.testId, overall: '', feedback }),
    ).rejects.toThrow(/graded in Quire/);
    expect((await submissionOf(t.testId)).gradingStatus).toBe('queued');
    expect(await answersOf(t.testId)).toEqual([]);
  });

  it('refuses a research slug before any test lookup', async () => {
    await expect(
      postTestFeedback({ course: research.slug, testId: randomUUID(), overall: '', feedback }),
    ).rejects.toThrow('No course found');
  });
});
