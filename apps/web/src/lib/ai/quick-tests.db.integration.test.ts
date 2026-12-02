// @vitest-environment node
// Quick-test gate and generation against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 AI_MOCK=1 DATABASE_URL=postgres://... pnpm --filter web exec vitest run db.integration
// Every row belongs to run-unique projects (children cascade); ai_usage is cleared first because its FK is SET NULL.
// No writes to the shared settings row: getAiSettings only reads it.
import { randomUUID } from 'node:crypto';
import type { ProjectMeta } from '@quire/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { aiUsage, notes, projects, sessions, testQuestions, tests } from '@/db/schema';
import { buildQuickTestInput, runQuickTestGeneration, startQuickTest } from './quick-tests';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newCourse(meta: Partial<ProjectMeta>) {
  const [p] = await db
    .insert(projects)
    .values({ slug: `quick-${RUN}-${projectIds.length}`, name: 'Quick', kind: 'course', meta })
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
  const note = (title: string, body: string, sessionId: string | null) => ({
    projectId: p.id,
    title,
    slug: `${title}-${RUN}`,
    body,
    sessionId,
  });
  await db
    .insert(notes)
    .values([
      note('a', `ALPHA-${RUN}`, l1.id),
      note('b', `BETA-${RUN}`, l2.id),
      note('c', `GAMMA-${RUN}`, null),
    ]);
  return { project: p, l1, l2 };
}

describe.skipIf(!run)('quick tests (integration)', () => {
  beforeAll(() => {
    vi.stubEnv('AI_MOCK', '1');
  });
  afterAll(async () => {
    if (projectIds.length) await db.delete(aiUsage).where(inArray(aiUsage.projectId, projectIds));
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('refuses an empty pick and an unlearned session, creating nothing', async () => {
    const { project, l2 } = await newCourse({
      type: 'theoretical',
      learnedThrough: { lecture: 1, recitation: null },
    });
    await expect(startQuickTest(project.id, [])).rejects.toThrow(/at least one/i);
    await expect(startQuickTest(project.id, [l2.id])).rejects.toThrow(/Only learned sessions/);
    expect(await db.select().from(tests).where(eq(tests.projectId, project.id))).toEqual([]);
  });

  it('builds the prompt from the picked session only', async () => {
    const { project, l1 } = await newCourse({
      type: 'theoretical',
      learnedThrough: { lecture: 1, recitation: null },
    });
    const { user, format } = await buildQuickTestInput(project.id, [l1.id]);
    expect(format).toBe('prove-refute-open');
    expect(user).toContain(`ALPHA-${RUN}`);
    expect(user).not.toContain(`BETA-${RUN}`);
    expect(user).not.toContain(`GAMMA-${RUN}`);
    expect(user).toContain('Equivalent to an open question');
  });

  it('starts a quick test as format quick, kind weekly, with the grading mode from the course', async () => {
    const a = await newCourse({ type: 'theoretical', learnedThrough: { lecture: 1, recitation: null } });
    const row = await startQuickTest(a.project.id, [a.l1.id]);
    expect(row).toMatchObject({
      format: 'quick',
      kind: 'weekly',
      gradingMode: 'in-app',
      status: 'generating',
    });
    const b = await newCourse({
      type: 'theoretical',
      gradingMode: 'chat',
      learnedThrough: { lecture: 1, recitation: null },
    });
    expect((await startQuickTest(b.project.id, [b.l1.id])).gradingMode).toBe('chat');
  });

  it('generates 3 recall + 2 classify questions with server-set choices and no PDF', async () => {
    const { project, l1 } = await newCourse({
      type: 'theoretical',
      learnedThrough: { lecture: 1, recitation: null },
    });
    const row = await startQuickTest(project.id, [l1.id]);
    await runQuickTestGeneration(project.id, row.id);
    const [t] = await db.select().from(tests).where(eq(tests.id, row.id));
    expect(t).toMatchObject({ status: 'ready', pdfPath: null });
    const qs = await db
      .select()
      .from(testQuestions)
      .where(eq(testQuestions.testId, row.id))
      .orderBy(asc(testQuestions.n));
    expect(qs.map((q) => q.type)).toEqual(['recall', 'recall', 'recall', 'classify', 'classify']);
    expect(qs.map((q) => q.n)).toEqual([1, 2, 3, 4, 5]);
    expect(qs[0]?.choices).toBeNull();
    expect(qs[3]?.choices).toHaveLength(3);
    const usage = await db.select().from(aiUsage).where(eq(aiUsage.projectId, project.id));
    expect(usage.map((u) => u.task)).toContain('test-quick');
  });

  it('fails at run time when the marker moved back after start', async () => {
    const { project, l1 } = await newCourse({
      type: 'theoretical',
      learnedThrough: { lecture: 1, recitation: null },
    });
    const row = await startQuickTest(project.id, [l1.id]);
    await db
      .update(projects)
      .set({ meta: { type: 'theoretical', learnedThrough: { lecture: 0, recitation: null } } })
      .where(eq(projects.id, project.id));
    await runQuickTestGeneration(project.id, row.id);
    const [t] = await db.select().from(tests).where(eq(tests.id, row.id));
    expect(t?.status).toBe('failed');
    expect(t?.error).toMatch(/Only learned sessions/);
  });
});
