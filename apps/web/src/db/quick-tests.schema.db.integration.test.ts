// @vitest-environment node
// Quick-test columns and the submission/answer tables (defaults, CHECKs, unique indexes, cascades) against a real,
// migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects, testAnswers, testQuestions, testSubmissions, tests } from '@/db/schema';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newTest() {
  const [p] = await db
    .insert(projects)
    .values({ slug: `quick-schema-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  const [t] = await db.insert(tests).values({ projectId: p.id, kind: 'weekly', title: 't' }).returning();
  if (!t) throw new Error('no test');
  const [q] = await db
    .insert(testQuestions)
    .values({ testId: t.id, n: 1, body: 'b', type: 'classify', choices: ['True', 'False'] })
    .returning();
  if (!q) throw new Error('no question');
  return { test: t, question: q };
}

describe.skipIf(!run)('quick-test schema (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('defaults a paper test to format paper with no grading mode', async () => {
    const { test } = await newTest();
    expect(test.format).toBe('paper');
    expect(test.gradingMode).toBeNull();
  });

  it('round-trips question type and choices', async () => {
    const { question } = await newTest();
    const [row] = await db.select().from(testQuestions).where(eq(testQuestions.id, question.id));
    expect(row?.type).toBe('classify');
    expect(row?.choices).toEqual(['True', 'False']);
  });

  it('allows only one submission per test, defaulting to an unsubmitted draft', async () => {
    const { test } = await newTest();
    const [s] = await db.insert(testSubmissions).values({ testId: test.id }).returning();
    expect(s?.gradingStatus).toBe('draft');
    expect(s?.submittedAt).toBeNull();
    await expect(db.insert(testSubmissions).values({ testId: test.id })).rejects.toThrow();
  });

  it('rejects an unknown grading status', async () => {
    const { test } = await newTest();
    await expect(
      db.insert(testSubmissions).values({ testId: test.id, gradingStatus: 'bogus' as never }),
    ).rejects.toThrow();
  });

  it('keeps one answer per question and upserts on that pair', async () => {
    const { test, question } = await newTest();
    const [s] = await db.insert(testSubmissions).values({ testId: test.id }).returning();
    if (!s) throw new Error('no submission');
    await db.insert(testAnswers).values({ submissionId: s.id, questionId: question.id, answer: 'first' });
    await expect(
      db.insert(testAnswers).values({ submissionId: s.id, questionId: question.id, answer: 'dup' }),
    ).rejects.toThrow();
    await db
      .insert(testAnswers)
      .values({ submissionId: s.id, questionId: question.id, answer: 'second' })
      .onConflictDoUpdate({
        target: [testAnswers.submissionId, testAnswers.questionId],
        set: { answer: 'second' },
      });
    const rows = await db
      .select()
      .from(testAnswers)
      .where(eq(testAnswers.submissionId, s.id))
      .orderBy(testAnswers.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.answer).toBe('second');
  });

  it('enforces the verdict and score checks', async () => {
    const { test, question } = await newTest();
    const [s] = await db.insert(testSubmissions).values({ testId: test.id }).returning();
    if (!s) throw new Error('no submission');
    const base = { submissionId: s.id, questionId: question.id };
    await expect(db.insert(testAnswers).values({ ...base, verdict: 'great' as never })).rejects.toThrow();
    await expect(db.insert(testAnswers).values({ ...base, score: 6 })).rejects.toThrow();
    await db.insert(testAnswers).values({ ...base, score: 0, verdict: 'correct' });
    await db.update(testAnswers).set({ score: 5 }).where(eq(testAnswers.submissionId, s.id));
    const [row] = await db.select().from(testAnswers).where(eq(testAnswers.submissionId, s.id));
    expect(row?.score).toBe(5);
  });

  it('cascades from the test to submissions and answers', async () => {
    const { test, question } = await newTest();
    const [s] = await db.insert(testSubmissions).values({ testId: test.id }).returning();
    if (!s) throw new Error('no submission');
    await db.insert(testAnswers).values({ submissionId: s.id, questionId: question.id });
    await db.delete(tests).where(eq(tests.id, test.id));
    const subs = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(testSubmissions)
      .where(inArray(testSubmissions.id, [s.id]));
    const ans = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(testAnswers)
      .where(eq(testAnswers.submissionId, s.id));
    expect(subs[0]?.n).toBe(0);
    expect(ans[0]?.n).toBe(0);
  });
});
