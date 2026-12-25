// Answering a quick test in the app: lazy draft submission, autosaved answers, and a one-shot submit that
// freezes the answers and (for in-app grading) enqueues the `grade-test` job in the same transaction.
// Data access only: no Next, so it can move to core/ and be called from other transports later.
import type { GradingStatus } from '@quire/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type JobsExecutor, jobQueue } from '@/core/jobs/queue';
import { db } from '@/db/client';
import { type TestAnswer, type TestSubmission, testAnswers, testSubmissions, tests } from '@/db/schema';
import { getTest } from '@/lib/tests';

export const GRADE_TEST_JOB = 'grade-test';
export const GRADE_MAX_ATTEMPTS = 3;
export const gradeDedupeKey = (submissionId: string) => `grade-test:${submissionId}`;
/** Payload of a `grade-test` job. `requestedBy` is the acting login, or 'system'. Acts on a submission id only. */
export const gradeTestPayload = z.object({
  submissionId: z.uuid(),
  requestedBy: z.string().min(1).max(200).default('system'),
});
export type GradeTestPayload = z.infer<typeof gradeTestPayload>;

export const MAX_ANSWER_CHARS = 20_000;
export const answerInput = z.object({
  questionId: z.uuid(),
  answer: z.string().max(MAX_ANSWER_CHARS),
  choice: z.string().max(200).nullable(),
});
export type AnswerInput = z.infer<typeof answerInput>;

/** A user-facing refusal: test not found, not a quick test, already submitted, bad choice. */
export class SubmissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SubmissionError';
  }
}

/** Queue grading of a submission; a no-op while a live job already holds the key. */
export function enqueueGrading(ex: JobsExecutor, submissionId: string, requestedBy: string, userId?: string) {
  return jobQueue(ex).enqueue(GRADE_TEST_JOB, { submissionId, requestedBy } satisfies GradeTestPayload, {
    dedupeKey: gradeDedupeKey(submissionId),
    maxAttempts: GRADE_MAX_ATTEMPTS,
    userId,
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type QuickTest = NonNullable<Awaited<ReturnType<typeof getTest>>>;

async function quickTestOr(projectId: string, testId: string): Promise<QuickTest> {
  const test = await getTest(projectId, testId);
  if (!test) throw new SubmissionError('Test not found.');
  if (test.format !== 'quick') throw new SubmissionError('Only quick tests are answered in the app.');
  if (test.status !== 'ready') throw new SubmissionError('This test is not ready to answer.');
  return test;
}

function checkAnswer(test: QuickTest, a: AnswerInput) {
  const q = test.questions.find((x) => x.id === a.questionId);
  if (!q) throw new SubmissionError('Unknown question.');
  if (a.choice === null) return;
  if (!q.choices?.includes(a.choice)) throw new SubmissionError('Invalid choice.');
}

/** Create the draft row if missing, then lock it so a save cannot interleave with a submit. */
async function lockedDraft(tx: Tx, testId: string, login: string): Promise<TestSubmission> {
  await tx.insert(testSubmissions).values({ testId, actorLogin: login }).onConflictDoNothing({
    target: testSubmissions.testId,
  });
  const [sub] = await tx
    .select()
    .from(testSubmissions)
    .where(eq(testSubmissions.testId, testId))
    .for('update');
  if (!sub) throw new SubmissionError('Could not open the submission.');
  if (sub.submittedAt !== null) throw new SubmissionError('Already submitted; answers are frozen.');
  return sub;
}

function upsertAnswer(tx: Tx, submissionId: string, a: AnswerInput) {
  return tx
    .insert(testAnswers)
    .values({ submissionId, questionId: a.questionId, answer: a.answer, choice: a.choice })
    .onConflictDoUpdate({
      target: [testAnswers.submissionId, testAnswers.questionId],
      set: { answer: a.answer, choice: a.choice, updatedAt: new Date() },
    });
}

/** The submission of a test with its answers; null before the first autosave. */
export async function getSubmission(
  testId: string,
): Promise<{ submission: TestSubmission; answers: TestAnswer[] } | null> {
  const [submission] = await db
    .select()
    .from(testSubmissions)
    .where(eq(testSubmissions.testId, testId))
    .limit(1);
  if (!submission) return null;
  const answers = await db
    .select()
    .from(testAnswers)
    .where(eq(testAnswers.submissionId, submission.id))
    .orderBy(testAnswers.id);
  return { submission, answers };
}

/** Autosave one answer. Lazily creates the draft submission; refuses once submitted. */
export async function saveDraftAnswer(input: {
  projectId: string;
  testId: string;
  login: string;
  answer: AnswerInput;
}): Promise<void> {
  const test = await quickTestOr(input.projectId, input.testId);
  checkAnswer(test, input.answer);
  await db.transaction(async (tx) => {
    const sub = await lockedDraft(tx, test.id, input.login);
    await upsertAnswer(tx, sub.id, input.answer);
    await tx.update(testSubmissions).set({ updatedAt: new Date() }).where(eq(testSubmissions.id, sub.id));
  });
}

/** Freeze the answers and queue grading (in-app) or hand over to chat. One submission per test. */
export async function submitQuickTest(input: {
  projectId: string;
  testId: string;
  login: string;
  userId?: string;
  answers: AnswerInput[];
}): Promise<{ submissionId: string; gradingStatus: 'queued' | 'chat' }> {
  const test = await quickTestOr(input.projectId, input.testId);
  for (const a of input.answers) checkAnswer(test, a);
  const mode = test.gradingMode === 'chat' ? 'chat' : 'queued';
  return db.transaction(async (tx) => {
    const sub = await lockedDraft(tx, test.id, input.login);
    for (const a of input.answers) await upsertAnswer(tx, sub.id, a);
    // One row per question, so the grader always sees the whole test.
    if (test.questions.length > 0)
      await tx
        .insert(testAnswers)
        .values(
          test.questions.map((q) => ({ submissionId: sub.id, questionId: q.id, answer: '', choice: null })),
        )
        .onConflictDoNothing({ target: [testAnswers.submissionId, testAnswers.questionId] });
    const now = new Date();
    const frozen = await tx
      .update(testSubmissions)
      .set({ submittedAt: now, gradingStatus: mode, actorLogin: input.login, error: null, updatedAt: now })
      .where(and(eq(testSubmissions.id, sub.id), isNull(testSubmissions.submittedAt)))
      .returning({ id: testSubmissions.id });
    if (frozen.length === 0) throw new SubmissionError('Already submitted.');
    if (mode === 'queued') await enqueueGrading(tx, sub.id, input.login, input.userId);
    return { submissionId: sub.id, gradingStatus: mode };
  });
}

/** Per test of a project: grading status and score sum (null until graded; the grader's feedback view renders it). */
export async function submissionSummaries(
  projectId: string,
): Promise<Record<string, { status: GradingStatus; score: number | null; max: number }>> {
  const rows = await db
    .select({
      testId: testSubmissions.testId,
      status: testSubmissions.gradingStatus,
      score: sql<number | null>`sum(${testAnswers.score})::int`,
      n: sql<number>`count(${testAnswers.id})::int`,
    })
    .from(testSubmissions)
    .innerJoin(tests, and(eq(tests.id, testSubmissions.testId), eq(tests.projectId, projectId)))
    .leftJoin(testAnswers, eq(testAnswers.submissionId, testSubmissions.id))
    .groupBy(testSubmissions.id)
    .orderBy(testSubmissions.id);
  return Object.fromEntries(
    rows.map((r) => [
      r.testId,
      { status: r.status, score: r.status === 'done' ? r.score : null, max: r.n * 5 },
    ]),
  );
}
