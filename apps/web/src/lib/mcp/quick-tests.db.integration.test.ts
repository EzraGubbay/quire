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
import { projects, sessions, testQuestions, tests } from '@/db/schema';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { createQuickTest } = await import('./quick-tests');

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
  afterAll(async () => {
    await db.delete(projects).where(like(projects.slug, `l5a-${RUN}-%`));
    await getSql().end({ timeout: 5 });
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
