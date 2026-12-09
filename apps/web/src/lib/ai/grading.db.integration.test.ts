// @vitest-environment node
// The grade-test job against a real, migrated Postgres with the mock grader. Opt-in:
//   QUIRE_DB_TESTS=1 AI_MOCK=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Submitting a test commits a `grade-test` job, and any job worker registered for that type on the same database (a
// dev or prod server, another test file) can claim it mid-test and grade or fail the submission under the assertions.
// So each test runs inside a transaction that is always rolled back (`inTx`): `db` routes to it while it is open,
// the jobs it queues are never visible to another worker, `failStaleGrading`'s global update is rolled back, and
// nothing is left behind. The real worker test still re-types its job to a run-unique type, so its tick cannot
// claim another file's committed `grade-test` job. The afterAll cleanup is a safety net. No settings writes:
// getAiSettings only reads.
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { jobQueue, PermanentJobError } from '@/core/jobs/queue';
import { createJobWorker } from '@/core/jobs/worker';
import { db, getSql } from '@/db/client';
import {
  aiUsage,
  type Job,
  jobs,
  notes,
  projects,
  rereadItems,
  sessions,
  testAnswers,
  testQuestions,
  testSubmissions,
  tests,
} from '@/db/schema';
import {
  GRADE_MAX_ATTEMPTS,
  GRADE_TEST_JOB,
  gradeDedupeKey,
  SubmissionError,
  submitQuickTest,
} from '@/lib/test-submissions';
import * as ledger from './ledger';
import * as provider from './provider';

// Each test runs inside a transaction that is rolled back (see `inTx`): `db` routes to it while it is open.
const scope = vi.hoisted(() => ({ tx: undefined as object | undefined }));
vi.mock('@/db/client', async (orig) => {
  const real = await orig<typeof import('@/db/client')>();
  const routed = new Proxy({} as typeof real.db, {
    get(_t, prop) {
      const target = (scope.tx ?? real.db) as unknown as Record<string | symbol, unknown>;
      const v = target[prop];
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return { ...real, db: routed };
});

vi.mock('./ledger', async (importOriginal) => {
  const orig = await importOriginal<typeof import('./ledger')>();
  // The real check reads system-wide spend and the cap, which other data on the database can change; covered elsewhere.
  return { ...orig, assertBudget: vi.fn(async () => ({}) as Awaited<ReturnType<typeof orig.assertBudget>>) };
});

const { failStaleGrading, gradeSubmission, gradeTestHandler, retryGrading } = await import('./grading');

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const login = `user-a-${RUN}`;
const projectIds: string[] = [];
class Rollback extends Error {}
/** Run `fn` with `db` routed to a transaction that is always rolled back (an assertion failure still propagates). */
async function inTx(fn: () => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      scope.tx = tx;
      try {
        await fn();
      } finally {
        scope.tx = undefined;
      }
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
const WORKER_TYPE = `grade-test-it-${RUN}`;
const ctx = (aborted = false) => ({
  signal: aborted ? AbortSignal.abort() : new AbortController().signal,
  workerId: 'w',
  heartbeat: async () => true,
});

async function seed(opts: { answerOne?: string } = {}) {
  const [p] = await db
    .insert(projects)
    .values({
      slug: `l4a-${RUN}-${projectIds.length}`,
      name: 'L4a',
      kind: 'course',
      meta: { type: 'mixed', learnedThrough: { lecture: 1, recitation: null } },
    })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  const [l1, l2] = await db
    .insert(sessions)
    .values([
      { projectId: p.id, kind: 'lecture', number: 1, title: 'One' },
      { projectId: p.id, kind: 'lecture', number: 2, title: 'Two' },
    ])
    .returning();
  if (!l1 || !l2) throw new Error('no sessions');
  await db.insert(notes).values([
    {
      projectId: p.id,
      title: 'a',
      slug: `a-${RUN}-${p.slug}`,
      body: `# Heading\n\nALPHA-${RUN}`,
      sessionId: l1.id,
    },
    { projectId: p.id, title: 'b', slug: `b-${RUN}-${p.slug}`, body: `BETA-${RUN}`, sessionId: l2.id },
  ]);
  const [t] = await db
    .insert(tests)
    .values({
      projectId: p.id,
      kind: 'weekly',
      status: 'ready',
      title: 'T',
      format: 'quick',
      gradingMode: 'in-app',
      sessionIds: [l1.id],
    })
    .returning();
  if (!t) throw new Error('no test');
  const qs = await db
    .insert(testQuestions)
    .values(
      [0, 1, 2, 3, 4].map((i) => ({
        testId: t.id,
        n: i + 1,
        body: `Question ${i + 1}`,
        modelAnswer: `Model ${i + 1}`,
        concept: `concept ${i + 1}`,
        type: i < 3 ? ('recall' as const) : ('classify' as const),
        choices: i < 3 ? null : ['True', 'False'],
      })),
    )
    .returning();
  qs.sort((a, b) => a.n - b.n);
  const { submissionId } = await submitQuickTest({
    projectId: p.id,
    testId: t.id,
    login,
    answers: qs.map((q, i) => ({
      questionId: q.id,
      answer: i === 0 && opts.answerOne ? opts.answerOne : `my answer ${i + 1}`,
      choice: q.choices ? 'False' : null,
    })),
  });
  return { project: p, l1, l2, test: t, qs, submissionId };
}

const submissionOf = async (id: string) =>
  (await db.select().from(testSubmissions).where(eq(testSubmissions.id, id)))[0];
const answersOf = (id: string) =>
  db.select().from(testAnswers).where(eq(testAnswers.submissionId, id)).orderBy(asc(testAnswers.questionId));
const jobRow = (submissionId: string, attempts: number): Job =>
  ({
    id: randomUUID(),
    type: GRADE_TEST_JOB,
    payload: { submissionId, requestedBy: login },
    attempts,
    maxAttempts: GRADE_MAX_ATTEMPTS,
  }) as Job;

describe.skipIf(!run)('grade-test job (integration)', () => {
  beforeAll(() => {
    vi.stubEnv('AI_MOCK', '1');
  });
  afterAll(async () => {
    if (projectIds.length) {
      await db.delete(aiUsage).where(inArray(aiUsage.projectId, projectIds));
      await db
        .delete(jobs)
        .where(
          and(
            inArray(jobs.type, [GRADE_TEST_JOB, WORKER_TYPE]),
            sql`${jobs.dedupeKey} in (select 'grade-test:' || s.id::text from test_submissions s join tests t on t.id = s.test_id where t.project_id in ${projectIds})`,
          ),
        );
      await db.delete(projects).where(inArray(projects.id, projectIds));
    }
    await getSql().end({ timeout: 5 });
  });

  it('grades a submission: feedback, results, marked test, usage and a re-read list', () =>
    inTx(async () => {
      const { project, test, qs, submissionId } = await seed();
      expect(await gradeSubmission(submissionId)).toBe('graded');
      const answers = await answersOf(submissionId);
      const byQ = new Map(answers.map((a) => [a.questionId, a]));
      const ordered = qs.map((q) => byQ.get(q.id));
      expect(ordered.map((a) => a?.verdict)).toEqual(['correct', 'partial', 'partial', 'partial', 'partial']);
      expect(ordered.map((a) => a?.score)).toEqual([5, 3, 3, 3, 3]);
      expect(ordered.every((a) => (a?.comment ?? '') !== '')).toBe(true);
      expect(ordered[1]?.fix).not.toBe('');
      const results = await db
        .select({ result: testQuestions.result })
        .from(testQuestions)
        .where(eq(testQuestions.testId, test.id))
        .orderBy(asc(testQuestions.n));
      expect(results.map((r) => r.result)).toEqual(['pass', 'partial', 'partial', 'partial', 'partial']);
      const sub = await submissionOf(submissionId);
      expect(sub).toMatchObject({ gradingStatus: 'done', error: null });
      expect(sub?.overall).toContain('AI_MOCK');
      expect(sub?.gradedAt).not.toBeNull();
      const [t] = await db.select().from(tests).where(eq(tests.id, test.id));
      expect(t?.status).toBe('marked');
      expect(t?.markedAt).not.toBeNull();
      const usage = await db
        .select()
        .from(aiUsage)
        .where(eq(aiUsage.projectId, project.id))
        .orderBy(asc(aiUsage.task));
      expect(usage.map((u) => [u.task, u.ok])).toEqual([
        ['reread', true],
        ['test-grade', true],
      ]);
      const reread = await db.select().from(rereadItems).where(eq(rereadItems.testId, test.id));
      expect(reread.length).toBeGreaterThan(0);
    }));

  it('is idempotent: a second run is skipped and spends nothing', () =>
    inTx(async () => {
      const { project, submissionId } = await seed();
      await gradeSubmission(submissionId);
      const count = async () =>
        (await db.select().from(aiUsage).where(eq(aiUsage.projectId, project.id))).length;
      const before = await count();
      expect(await gradeSubmission(submissionId)).toBe('skipped');
      expect(await count()).toBe(before);
    }));

  it('builds the prompt from learned sessions only and fences the answers', () =>
    inTx(async () => {
      const { l2, test, submissionId } = await seed();
      // Lecture 2 has a note but is not learned: adding it to the test must not leak it into the prompt.
      await db
        .update(tests)
        .set({ sessionIds: [...test.sessionIds, l2.id] })
        .where(eq(tests.id, test.id));
      const spy = vi.spyOn(provider, 'chat');
      try {
        await gradeSubmission(submissionId);
        const user = (spy.mock.calls[0]?.[0] ?? []).map((m) => String(m.content)).join('\n');
        expect(user).toContain(`ALPHA-${RUN}`);
        expect(user).not.toContain(`BETA-${RUN}`);
        expect(user).toContain('<student_answer>my answer 1</student_answer>');
        expect(user).toContain('Choices: True · False');
      } finally {
        spy.mockRestore();
      }
    }));

  it('retries a failure (queued with the error), then fails it for good on the last attempt', () =>
    inTx(async () => {
      const { project, submissionId } = await seed({ answerOne: 'MOCK_FAIL_ALWAYS' });
      const before = await answersOf(submissionId);
      await expect(gradeTestHandler(jobRow(submissionId, 1), ctx())).rejects.toThrow();
      let sub = await submissionOf(submissionId);
      expect(sub?.gradingStatus).toBe('queued');
      expect(sub?.error).toBeTruthy();
      await expect(gradeTestHandler(jobRow(submissionId, GRADE_MAX_ATTEMPTS), ctx())).rejects.toThrow();
      sub = await submissionOf(submissionId);
      expect(sub?.gradingStatus).toBe('failed');
      const after = await answersOf(submissionId);
      expect(after.map((a) => [a.answer, a.choice])).toEqual(before.map((a) => [a.answer, a.choice]));
      expect(after.every((a) => a.verdict === null)).toBe(true);
      const failedUsage = await db
        .select()
        .from(aiUsage)
        .where(and(eq(aiUsage.projectId, project.id), eq(aiUsage.ok, false)));
      expect(failedUsage.length).toBe(2);
    }));

  it('fails a budget refusal at once, without retry or a failed usage row', () =>
    inTx(async () => {
      const { project, submissionId } = await seed();
      const summary = {
        monthToDate: 25,
        cap: 25,
        fraction: 1,
        state: 'capped',
        resetsOn: '1 Dec',
        byTask: [],
        byDay: [],
      } as const;
      vi.mocked(ledger.assertBudget).mockRejectedValueOnce(
        new ledger.BudgetError({ ...summary, byTask: [], byDay: [] }, 1),
      );
      await expect(gradeTestHandler(jobRow(submissionId, 1), ctx())).rejects.toBeInstanceOf(
        PermanentJobError,
      );
      const sub = await submissionOf(submissionId);
      expect(sub?.gradingStatus).toBe('failed');
      expect(sub?.error).toContain('budget');
      expect(await db.select().from(aiUsage).where(eq(aiUsage.projectId, project.id))).toEqual([]);
    }));

  it('rejects a malformed payload as permanent', () =>
    inTx(async () => {
      const bad = { ...jobRow(randomUUID(), 1), payload: {} } as Job;
      await expect(gradeTestHandler(bad, ctx())).rejects.toBeInstanceOf(PermanentJobError);
    }));

  it('retries a failed grading: re-queued, answers untouched, one new live job; refuses a done one', () =>
    inTx(async () => {
      const { project, test, submissionId } = await seed({ answerOne: 'MOCK_FAIL_ALWAYS' });
      await expect(gradeTestHandler(jobRow(submissionId, GRADE_MAX_ATTEMPTS), ctx())).rejects.toThrow();
      const before = await answersOf(submissionId);
      await retryGrading(project.id, test.id, login);
      const sub = await submissionOf(submissionId);
      expect(sub).toMatchObject({ gradingStatus: 'queued', error: null });
      const live = await db
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.type, GRADE_TEST_JOB),
            eq(jobs.dedupeKey, gradeDedupeKey(submissionId)),
            sql`${jobs.status} in ('queued', 'running', 'failed')`,
          ),
        );
      expect(live).toHaveLength(1);
      const after = await answersOf(submissionId);
      expect(after.map((a) => [a.answer, a.choice])).toEqual(before.map((a) => [a.answer, a.choice]));
      await db
        .update(testSubmissions)
        .set({ gradingStatus: 'done' })
        .where(eq(testSubmissions.id, submissionId));
      await expect(retryGrading(project.id, test.id, login)).rejects.toBeInstanceOf(SubmissionError);
    }));

  it('runs end to end through the real worker under a run-unique job type', () =>
    inTx(async () => {
      const { submissionId } = await seed();
      await db
        .update(jobs)
        .set({ type: WORKER_TYPE })
        .where(and(eq(jobs.type, GRADE_TEST_JOB), eq(jobs.dedupeKey, gradeDedupeKey(submissionId))));
      const worker = createJobWorker({
        queue: jobQueue(db),
        paused: async () => false,
        handlers: new Map([[WORKER_TYPE, gradeTestHandler]]),
      });
      expect(await worker.tick()).toBe('ran');
      const [job] = await db
        .select()
        .from(jobs)
        .where(eq(jobs.dedupeKey, gradeDedupeKey(submissionId)));
      expect(job?.status).toBe('done');
      expect((await submissionOf(submissionId))?.gradingStatus).toBe('done');
    }));

  it('boot reconciler fails orphaned gradings only', () =>
    inTx(async () => {
      const orphan = await seed();
      const held = await seed();
      const fresh = await seed();
      // The orphan lost its job; the held one keeps a live job; the fresh one is inside the cutoff.
      await db.delete(jobs).where(eq(jobs.dedupeKey, gradeDedupeKey(orphan.submissionId)));
      const old = sql`now() - interval '30 minutes'`;
      await db
        .update(testSubmissions)
        .set({ gradingStatus: 'grading', updatedAt: old })
        .where(eq(testSubmissions.id, orphan.submissionId));
      await db
        .update(testSubmissions)
        .set({ updatedAt: old })
        .where(eq(testSubmissions.id, held.submissionId));
      await db.delete(jobs).where(eq(jobs.dedupeKey, gradeDedupeKey(fresh.submissionId)));
      await db
        .update(testSubmissions)
        .set({ gradingStatus: 'grading' })
        .where(eq(testSubmissions.id, fresh.submissionId));
      expect(await failStaleGrading(20)).toBeGreaterThanOrEqual(1);
      const o = await submissionOf(orphan.submissionId);
      expect(o?.gradingStatus).toBe('failed');
      expect(o?.error).toContain('interrupted');
      expect((await submissionOf(held.submissionId))?.gradingStatus).toBe('queued');
      expect((await submissionOf(fresh.submissionId))?.gradingStatus).toBe('grading');
    }));
});
