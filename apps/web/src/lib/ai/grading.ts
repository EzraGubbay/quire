// Quick-test grading: the durable `grade-test` job grades a submitted test against the model answers and the covered
// sessions' material, writes per-answer feedback, maps verdicts onto test_questions.result and marks the test.
// Data and model access only: no Next APIs, because the job runs outside any request.
import { type GradingStatus, VERDICT_RESULT, VERDICTS } from '@quire/shared';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { PermanentJobError } from '@/core/jobs/queue';
import { type JobHandler, registerJobHandler } from '@/core/jobs/worker';
import { db } from '@/db/client';
import { type TestQuestion, testAnswers, testQuestions, testSubmissions, tests } from '@/db/schema';
import { getProjectById, projectMeta } from '@/lib/projects';
import { learnedSessions } from '@/lib/sessions';
import {
  enqueueGrading,
  GRADE_TEST_JOB,
  gradeDedupeKey,
  gradeTestPayload,
  SubmissionError,
} from '@/lib/test-submissions';
import { getTest } from '@/lib/tests';
import { assertBudget, BudgetError, estimateTokens, recordUsage } from './ledger';
import { GRADE_SYSTEM, TYPE_HINT } from './prompts/tests';
import { chat, ProviderError } from './provider';
import { type AiSettings, costFor, getAiSettings } from './settings';
import { notesForSessions, parseJsonObject, runReread, slideText } from './tests';

export const gradeFeedbackSchema = z.object({
  n: z.coerce.number().int().min(1),
  verdict: z.enum(VERDICTS),
  score: z.coerce
    .number()
    .min(0)
    .max(5)
    .transform((x) => Math.round(x)), // 4.5 becomes 5; the DB check is 0..5
  comment: z.string().trim().max(2000).default(''),
  fix: z.string().trim().max(1000).default(''),
});
export const gradeOutputSchema = z.object({
  overall: z.string().trim().max(1000).default(''),
  feedback: z.array(gradeFeedbackSchema).min(1).max(10),
});
export type GradeOutput = z.infer<typeof gradeOutputSchema>;
type Feedback = GradeOutput['feedback'][number];

/** The model used for grading: the optional `models.testGrade`, else the weekly test model. */
export const gradeModel = (s: AiSettings) => s.models.testGrade ?? s.models.testWeekly;

/** One entry per question, keyed by question id. Unknown numbers are dropped; a missing or doubled one throws. */
export function matchFeedback(
  questions: Pick<TestQuestion, 'id' | 'n'>[],
  out: GradeOutput,
): Map<string, Feedback> {
  const byN = new Map<number, Feedback>();
  const known = new Set(questions.map((q) => q.n));
  for (const f of out.feedback) {
    if (!known.has(f.n)) continue;
    if (byN.has(f.n)) throw new Error(`The grader graded question ${f.n} twice.`);
    byN.set(f.n, f);
  }
  const matched = new Map<string, Feedback>();
  for (const q of questions) {
    const f = byN.get(q.n);
    if (!f) throw new Error(`The grader skipped question ${q.n}.`);
    matched.set(q.id, f);
  }
  return matched;
}

const REF_PART_CHARS = 12_000;
const REF_TOTAL_CHARS = 48_000;
const fence = (text: string, tag: string) => text.replaceAll(`</${tag}>`, `<\\/${tag}>`);

/** The grading prompt: the questions with the student's answers, then the learned covered sessions' material. */
export async function buildGradeInput(projectId: string, testId: string, questions: TestQuestion[]) {
  const project = await getProjectById(projectId);
  const test = await getTest(projectId, testId);
  if (!project || !test) throw new PermanentJobError('test not found');
  const [sub] = await db
    .select({ id: testSubmissions.id })
    .from(testSubmissions)
    .where(eq(testSubmissions.testId, testId));
  const answers = sub
    ? await db.select().from(testAnswers).where(eq(testAnswers.submissionId, sub.id)).orderBy(testAnswers.id)
    : [];
  const byQuestion = new Map(answers.map((a) => [a.questionId, a]));
  const meta = projectMeta(project);
  const qa = questions.map((q) => {
    const a = byQuestion.get(q.id);
    const lines = [
      `## Q${q.n} (${q.type ?? 'question'}; concept: ${q.concept || 'n/a'})`,
      `<question>${q.body}</question>`,
    ];
    const hasChoices = q.type === 'classify' && q.choices !== null && q.choices.length > 0;
    if (hasChoices) lines.push(`Choices: ${q.choices?.join(' · ')}`);
    else if (q.type === 'classify') lines.push('Format: answer under Idea / Algorithm / Correctness / Time');
    lines.push(`<model_answer>${q.modelAnswer}</model_answer>`);
    if (hasChoices)
      lines.push(`<student_choice>${fence(a?.choice ?? 'none', 'student_choice')}</student_choice>`);
    lines.push(`<student_answer>${fence(a?.answer || '(empty)', 'student_answer')}</student_answer>`);
    return lines.join('\n');
  });
  // Learned sessions only: the marker may have moved back since the test was generated.
  const learned = new Set((await learnedSessions(projectId)).map((s) => s.id));
  const ids = test.sessionIds.filter((id) => learned.has(id));
  const parts = [
    `# Course\n${project.name}\n${TYPE_HINT[meta.type]}`,
    `# Questions and answers\n${qa.join('\n\n')}`,
  ];
  if (ids.length === 0) {
    parts.push('No reference material: grade against the model answers only.');
  } else {
    const { chosen, coveredSessions } = await notesForSessions(projectId, ids);
    const slides = await slideText(
      projectId,
      ids.filter((id) => !coveredSessions.has(id)),
    );
    const refs = [
      ...chosen.filter((n) => n.sessionId !== null).map((n) => `## Note: ${n.title}\n${n.body}`),
      ...slides.map((d) => `## Slides: ${d.title}\n${d.text}`),
    ];
    let used = 0;
    const kept: string[] = [];
    for (const r of refs) {
      const piece = r.slice(0, Math.min(REF_PART_CHARS, REF_TOTAL_CHARS - used));
      if (piece.length === 0) break;
      kept.push(piece);
      used += piece.length;
    }
    parts.push(`# Reference material (the sessions this test covers)\n${kept.join('\n\n')}`);
  }
  parts.push('Return only the JSON object.');
  return { system: GRADE_SYSTEM, user: parts.join('\n\n---\n\n') };
}

/** Writes feedback, maps verdicts to results, closes the submission and marks the test, in one transaction.
 *  Returns false (and writes nothing) when the submission is not in one of `from` (already graded, or deleted). */
export async function applyGradeFeedback(input: {
  submissionId: string;
  testId: string;
  questions: Pick<TestQuestion, 'id' | 'n'>[];
  out: GradeOutput;
  from: GradingStatus[];
}): Promise<boolean> {
  const matched = matchFeedback(input.questions, input.out);
  return db.transaction(async (tx) => {
    const [sub] = await tx
      .select({ status: testSubmissions.gradingStatus })
      .from(testSubmissions)
      .where(eq(testSubmissions.id, input.submissionId))
      .for('update');
    if (!sub || !input.from.includes(sub.status)) return false;
    const now = new Date();
    for (const q of input.questions) {
      const f = matched.get(q.id);
      if (!f) continue;
      const { verdict, score, comment, fix } = f;
      await tx
        .insert(testAnswers)
        .values({ submissionId: input.submissionId, questionId: q.id, verdict, score, comment, fix })
        .onConflictDoUpdate({
          target: [testAnswers.submissionId, testAnswers.questionId],
          set: { verdict, score, comment, fix, updatedAt: now },
        });
      await tx
        .update(testQuestions)
        .set({ result: VERDICT_RESULT[verdict] })
        .where(eq(testQuestions.id, q.id));
    }
    await tx
      .update(testSubmissions)
      .set({ gradingStatus: 'done', overall: input.out.overall, error: null, gradedAt: now, updatedAt: now })
      .where(eq(testSubmissions.id, input.submissionId));
    await tx
      .update(tests)
      .set({ status: 'marked', markedAt: now, updatedAt: now })
      .where(eq(tests.id, input.testId));
    return true;
  });
}

const messageOf = (err: unknown) =>
  err instanceof ProviderError ? `${err.kind}: ${err.message}` : ((err as Error)?.message ?? String(err));

/** Grades one submission. Idempotent: a done or deleted submission is skipped. Throws PermanentJobError for
 *  cases retrying cannot fix. */
export async function gradeSubmission(
  submissionId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<'graded' | 'skipped'> {
  const [sub] = await db.select().from(testSubmissions).where(eq(testSubmissions.id, submissionId));
  if (!sub || sub.gradingStatus === 'done') return 'skipped';
  // 'failed' is accepted so a job already running when a manual Retry flips the row still works.
  if (!['queued', 'grading', 'failed'].includes(sub.gradingStatus))
    throw new PermanentJobError(`not gradable in status ${sub.gradingStatus}`);
  const [row] = await db.select({ projectId: tests.projectId }).from(tests).where(eq(tests.id, sub.testId));
  if (!row) return 'skipped';
  const { projectId } = row;
  const test = await getTest(projectId, sub.testId);
  if (!test) return 'skipped';
  await db
    .update(testSubmissions)
    .set({ gradingStatus: 'grading', updatedAt: new Date() })
    .where(eq(testSubmissions.id, submissionId));
  const s = await getAiSettings();
  const model = gradeModel(s);
  try {
    const prompt = await buildGradeInput(projectId, test.id, test.questions);
    const cost = costFor(s.prices, model, {
      input: estimateTokens(prompt.system) + estimateTokens(prompt.user),
      cached: 0,
      output: 1500,
    });
    try {
      await assertBudget(cost, s);
    } catch (err) {
      // A retry within minutes cannot lift the cap; the student's Retry can, once it is raised.
      if (err instanceof BudgetError) throw new PermanentJobError(err.message);
      throw err;
    }
    opts.signal?.throwIfAborted(); // the last checkpoint before the paid call
    const res = await chat(
      [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      { model, json: true, maxTokens: 4000, settings: s, timeoutMs: 300_000 },
    );
    await recordUsage({ projectId, task: 'test-grade', model: res.model, usage: res.usage, settings: s });
    const parsed = gradeOutputSchema.safeParse(parseJsonObject(res.text));
    if (!parsed.success)
      throw new Error(
        `The grader's answer was not valid (${parsed.error.issues[0]?.message ?? 'bad shape'}).`,
      );
    await applyGradeFeedback({
      submissionId,
      testId: test.id,
      questions: test.questions,
      out: parsed.data,
      from: ['queued', 'grading', 'failed'],
    });
  } catch (err) {
    if (!(err instanceof PermanentJobError) && !opts.signal?.aborted) {
      await recordUsage({
        projectId,
        task: 'test-grade',
        model,
        usage: { input: 0, cached: 0, output: 0 },
        ok: false,
        error: messageOf(err),
      }).catch(() => {});
    }
    throw err;
  }
  // Best effort: the grading is committed. runReread catches its own model errors.
  await runReread(projectId, test.id).catch((err) =>
    console.warn('[grade] re-read list failed', (err as Error)?.name ?? 'Error'),
  );
  return 'graded';
}

/** Records a failed attempt. Final: 'failed' (the page offers Retry). Otherwise back to 'queued' with the error, since
 *  the worker will try again. Never overwrites a graded submission. */
async function noteGradingError(submissionId: string, err: unknown, final: boolean) {
  await db
    .update(testSubmissions)
    .set({
      gradingStatus: final ? 'failed' : 'queued',
      error: messageOf(err).slice(0, 2000),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(testSubmissions.id, submissionId),
        sql`${testSubmissions.gradingStatus} in ('queued', 'grading')`,
      ),
    );
}

export const gradeTestHandler: JobHandler<unknown> = async (job, ctx) => {
  const p = gradeTestPayload.safeParse(job.payload);
  if (!p.success) throw new PermanentJobError('invalid grade-test payload');
  try {
    await gradeSubmission(p.data.submissionId, { signal: ctx.signal });
  } catch (err) {
    if (ctx.signal.aborted) throw err; // the worker releases the job; the status stays 'grading' and the job runs again
    const final = err instanceof PermanentJobError || job.attempts >= job.maxAttempts;
    await noteGradingError(p.data.submissionId, err, final);
    throw err;
  }
};

export function registerGradeTestJob(): void {
  registerJobHandler(GRADE_TEST_JOB, gradeTestHandler);
}

/** Re-queues a failed submission (answers untouched). Throws SubmissionError when it is not 'failed'. */
export async function retryGrading(
  projectId: string,
  testId: string,
  login: string,
  userId?: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [sub] = await tx
      .select({ id: testSubmissions.id, status: testSubmissions.gradingStatus })
      .from(testSubmissions)
      .innerJoin(tests, and(eq(tests.id, testSubmissions.testId), eq(tests.projectId, projectId)))
      .where(eq(testSubmissions.testId, testId))
      .for('update', { of: testSubmissions });
    if (!sub) throw new SubmissionError('Submission not found.');
    if (sub.status !== 'failed') throw new SubmissionError('Only a failed grading can be retried.');
    await tx
      .update(testSubmissions)
      .set({ gradingStatus: 'queued', error: null, updatedAt: new Date() })
      .where(eq(testSubmissions.id, sub.id));
    // The earlier job is dead, so its dedupe key is free and a new job is created.
    await enqueueGrading(tx, sub.id, login, userId);
  });
}

/** Boot: fails submissions left queued/grading with no live grade-test job (it died, or was killed after its last
 *  attempt without running the handler), so the page offers Retry instead of "Grading…" forever. */
export async function failStaleGrading(olderThanMinutes = 20): Promise<number> {
  const rows = await db.execute<{ id: string }>(sql`
    update test_submissions s
    set grading_status = 'failed',
        error = 'Grading was interrupted. Retry to grade it again.',
        updated_at = now()
    where s.grading_status in ('queued', 'grading')
      and s.updated_at < now() - make_interval(mins => ${olderThanMinutes})
      and not exists (
        select 1 from jobs j
        where j.type = ${GRADE_TEST_JOB}
          and j.dedupe_key = ${sql`${gradeDedupeKey('')} || s.id::text`}
          and j.status in ('queued', 'running', 'failed'))
    returning s.id`);
  return rows.length;
}
