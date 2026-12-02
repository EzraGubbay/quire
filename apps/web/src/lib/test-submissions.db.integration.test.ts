// @vitest-environment node
// Quick-test submissions against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Rows are run-unique and deleted afterwards. No settings writes, so this runs in the parallel lane.
import { randomUUID } from 'node:crypto';
import { eq, inArray, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { jobs, projects, testAnswers, testQuestions, testSubmissions, tests } from '@/db/schema';
import {
  getSubmission,
  gradeDedupeKey,
  saveDraftAnswer,
  submissionSummaries,
  submitQuickTest,
} from '@/lib/test-submissions';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const login = `user-a-${RUN}`;

async function seedProject(suffix: string) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `l3a-${RUN}-${suffix}`, name: `L3a ${suffix}`, kind: 'course', meta: { type: 'mixed' } })
    .returning();
  return p!;
}

async function seedTest(
  projectId: string,
  opts: { format: 'quick' | 'paper'; gradingMode?: 'in-app' | 'chat' },
) {
  const [t] = await db
    .insert(tests)
    .values({
      projectId,
      kind: 'weekly',
      status: 'ready',
      title: 'T',
      format: opts.format,
      gradingMode: opts.format === 'quick' ? (opts.gradingMode ?? 'in-app') : null,
    })
    .returning();
  const qs = await db
    .insert(testQuestions)
    .values(
      [0, 1, 2, 3, 4].map((i) => ({
        testId: t!.id,
        n: i + 1,
        body: `Q${i + 1}`,
        type: i < 3 ? ('recall' as const) : ('classify' as const),
        choices: i < 3 ? null : ['True', 'False'],
      })),
    )
    .returning();
  qs.sort((a, b) => a.n - b.n);
  return { test: t!, qs };
}

const ans = (questionId: string, answer: string, choice: string | null = null) => ({
  questionId,
  answer,
  choice,
});

describe.skipIf(!run)('quick-test submissions (integration)', () => {
  let project: Awaited<ReturnType<typeof seedProject>>;
  let other: Awaited<ReturnType<typeof seedProject>>;
  const projectIds: string[] = [];

  beforeAll(async () => {
    project = await seedProject('a');
    other = await seedProject('b');
    projectIds.push(project.id, other.id);
  });
  afterAll(async () => {
    // jobs has no FK to submissions: delete the run's jobs before the projects.
    const subs = await db
      .select({ id: testSubmissions.id })
      .from(testSubmissions)
      .innerJoin(tests, eq(tests.id, testSubmissions.testId))
      .where(inArray(tests.projectId, projectIds));
    if (subs.length > 0) {
      await db.delete(jobs).where(
        inArray(
          jobs.dedupeKey,
          subs.map((s) => gradeDedupeKey(s.id)),
        ),
      );
    }
    await db.delete(projects).where(like(projects.slug, `l3a-${RUN}-%`));
    await getSql().end({ timeout: 5 });
  });

  const jobsFor = (submissionId: string) =>
    db
      .select()
      .from(jobs)
      .where(eq(jobs.dedupeKey, gradeDedupeKey(submissionId)));

  it('creates the draft lazily and upserts the same answer row', async () => {
    const { test, qs } = await seedTest(project.id, { format: 'quick' });
    expect(await getSubmission(test.id)).toBeNull();

    await saveDraftAnswer({ projectId: project.id, testId: test.id, login, answer: ans(qs[0]!.id, 'first') });
    await saveDraftAnswer({
      projectId: project.id,
      testId: test.id,
      login,
      answer: ans(qs[0]!.id, 'second'),
    });

    const got = await getSubmission(test.id);
    expect(got?.submission.gradingStatus).toBe('draft');
    expect(got?.submission.submittedAt).toBeNull();
    expect(got?.submission.actorLogin).toBe(login);
    expect(got?.answers).toHaveLength(1);
    expect(got?.answers[0]?.answer).toBe('second');
    expect(await jobsFor(got!.submission.id)).toHaveLength(0);
  });

  it('refuses invalid saves', async () => {
    const { test, qs } = await seedTest(project.id, { format: 'quick' });
    const base = { projectId: project.id, testId: test.id, login };
    await expect(saveDraftAnswer({ ...base, answer: ans(qs[3]!.id, 'x', 'Maybe') })).rejects.toThrow(
      'Invalid choice',
    );
    await expect(saveDraftAnswer({ ...base, answer: ans(qs[0]!.id, 'x', 'True') })).rejects.toThrow(
      'Invalid choice',
    );
    const foreign = await seedTest(project.id, { format: 'quick' });
    await expect(saveDraftAnswer({ ...base, answer: ans(foreign.qs[0]!.id, 'x') })).rejects.toThrow(
      'Unknown question',
    );
    await expect(
      saveDraftAnswer({ projectId: other.id, testId: test.id, login, answer: ans(qs[0]!.id, 'x') }),
    ).rejects.toThrow('Test not found');
    const paper = await seedTest(project.id, { format: 'paper' });
    await expect(
      saveDraftAnswer({ ...base, testId: paper.test.id, answer: ans(paper.qs[0]!.id, 'x') }),
    ).rejects.toThrow('Only quick tests');
    await expect(submitQuickTest({ ...base, testId: paper.test.id, answers: [] })).rejects.toThrow(
      'Only quick tests',
    );
    expect(await getSubmission(test.id)).toBeNull();
    expect(await getSubmission(paper.test.id)).toBeNull();
  });

  it('submit freezes the answers and enqueues exactly one grade-test job', async () => {
    const { test, qs } = await seedTest(project.id, { format: 'quick' });
    const base = { projectId: project.id, testId: test.id, login };
    await saveDraftAnswer({ ...base, answer: ans(qs[0]!.id, 'draft text') });

    const res = await submitQuickTest({
      ...base,
      answers: [ans(qs[0]!.id, 'final text'), ans(qs[1]!.id, 'b'), ans(qs[3]!.id, 'because', 'True')],
    });
    expect(res.gradingStatus).toBe('queued');

    const got = await getSubmission(test.id);
    expect(got?.submission.submittedAt).not.toBeNull();
    expect(got?.submission.gradingStatus).toBe('queued');
    expect(got?.answers).toHaveLength(5);
    expect(got?.answers.filter((a) => a.answer === '' && a.choice === null)).toHaveLength(2);
    expect(got?.answers.find((a) => a.questionId === qs[0]!.id)?.answer).toBe('final text');

    const queued = await jobsFor(res.submissionId);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      type: 'grade-test',
      maxAttempts: 3,
      payload: { submissionId: res.submissionId, requestedBy: login },
    });

    // A second submit and a late autosave are refused; nothing changes.
    await expect(submitQuickTest({ ...base, answers: [ans(qs[0]!.id, 'changed')] })).rejects.toThrow(
      'Already submitted',
    );
    await expect(saveDraftAnswer({ ...base, answer: ans(qs[0]!.id, 'changed') })).rejects.toThrow(
      'Already submitted',
    );
    expect(await jobsFor(res.submissionId)).toHaveLength(1);
    const after = await db.select().from(testAnswers).where(eq(testAnswers.submissionId, res.submissionId));
    expect(after.find((a) => a.questionId === qs[0]!.id)?.answer).toBe('final text');
  });

  it('two concurrent submits give one winner and one job', async () => {
    const { test, qs } = await seedTest(project.id, { format: 'quick' });
    const base = { projectId: project.id, testId: test.id, login, answers: [ans(qs[0]!.id, 'x')] };
    const results = await Promise.allSettled([submitQuickTest(base), submitQuickTest(base)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const got = await getSubmission(test.id);
    expect(await jobsFor(got!.submission.id)).toHaveLength(1);
  });

  it('chat-mode submit goes to chat with no job', async () => {
    const { test, qs } = await seedTest(project.id, { format: 'quick', gradingMode: 'chat' });
    const res = await submitQuickTest({
      projectId: project.id,
      testId: test.id,
      login,
      answers: [ans(qs[0]!.id, 'x')],
    });
    expect(res.gradingStatus).toBe('chat');
    expect((await getSubmission(test.id))?.submission.gradingStatus).toBe('chat');
    expect(await jobsFor(res.submissionId)).toHaveLength(0);
  });

  it('summaries map each test to its status with a null score before grading', async () => {
    const draft = await seedTest(other.id, { format: 'quick' });
    await saveDraftAnswer({
      projectId: other.id,
      testId: draft.test.id,
      login,
      answer: ans(draft.qs[0]!.id, 'x'),
    });
    const sent = await seedTest(other.id, { format: 'quick' });
    await submitQuickTest({ projectId: other.id, testId: sent.test.id, login, answers: [] });
    const chat = await seedTest(other.id, { format: 'quick', gradingMode: 'chat' });
    await submitQuickTest({ projectId: other.id, testId: chat.test.id, login, answers: [] });

    const sums = await submissionSummaries(other.id);
    expect(sums[draft.test.id]).toEqual({ status: 'draft', score: null, max: 5 });
    expect(sums[sent.test.id]).toEqual({ status: 'queued', score: null, max: 25 });
    expect(sums[chat.test.id]).toEqual({ status: 'chat', score: null, max: 25 });
    expect(Object.keys(sums)).toHaveLength(3);
  });
});
