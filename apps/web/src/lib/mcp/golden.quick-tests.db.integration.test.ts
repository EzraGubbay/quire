// @vitest-environment node
// Golden transcripts of the quick-test tools (create_test, get_test_submission, post_test_feedback) against a
// seeded, synthetic course in chat grading mode, through the real SDK over an in-memory transport. Opt-in, like
// the other db.integration tests, and ONLY against a throwaway database:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run golden.quick-tests
// Regenerate with UPDATE_GOLDENS=1 and review the diff.
//
// Parallel lane: the projects are run-unique and removed afterwards, no settings row is written, the re-read
// model call and the after() scheduling are mocked, and the chat-mode submit enqueues no job.
import { randomUUID } from 'node:crypto';
import { asc, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  assertNoStale,
  connectMcp,
  expectGolden,
  goldenDirs,
  goldenResult,
  type NormCtx,
  normalize,
  pinEnv,
} from '@/lib/testing/mcp-golden';

vi.mock('@/lib/ai/tests', () => ({ runReread: vi.fn(async () => {}) }));
vi.mock('next/server', () => ({ after: (fn: () => void) => fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
if (run) pinEnv();

const golden = () => goldenDirs(import.meta.url, 'course-quick');

const STEPS = [
  'create_test',
  'create_test.unlearned-session',
  'create_test.research-slug',
  'get_test_submission.none',
  'get_test_submission',
  'get_test_submission.research-slug',
  'post_test_feedback.count-mismatch',
  'post_test_feedback',
  'post_test_feedback.double-post',
  'post_test_feedback.research-slug',
];

describe.skipIf(!run)('MCP golden transcripts, quick tests (integration)', () => {
  const ids: Record<string, string> = {};
  let courseSlug = '';
  let researchSlug = '';

  beforeAll(async () => {
    const { createCourse, updateProject } = await import('@/lib/projects');
    const { createSession } = await import('@/lib/sessions');
    const { db } = await import('@/db/client');
    const { projects } = await import('@/db/schema');
    const course = await createCourse({
      name: `Golden Quick ${RUN}`,
      description: '',
      type: 'mixed',
      code: '',
      semester: '',
      links: [],
    } as never);
    await updateProject(course.id, {
      meta: { gradingMode: 'chat', learnedThrough: { lecture: 1, recitation: null } },
    });
    await createSession(course.id, { kind: 'lecture', number: 1, title: 'Intro' } as never);
    await createSession(course.id, { kind: 'lecture', number: 2, title: 'Next' } as never);
    const [research] = await db
      .insert(projects)
      .values({
        slug: `golden-quick-research-${RUN}`,
        name: `Golden Quick Research ${RUN}`,
        kind: 'research',
      })
      .returning();
    ids.course = course.id;
    ids.research = research!.id;
    courseSlug = course.slug;
    researchSlug = research!.slug;
  });
  afterAll(async () => {
    const { db, getSql } = await import('@/db/client');
    const { projects } = await import('@/db/schema');
    await db.delete(projects).where(like(projects.slug, `%${RUN}%`));
    await getSql().end();
  });

  const ctxFor = (step: string): NormCtx => ({
    ids,
    slugs: { [courseSlug]: 'course', [researchSlug]: 'research' },
    run: RUN,
    filesDir: '',
    step,
  });

  type ToolRes = { content?: unknown[]; isError?: boolean };
  const textOf = (r: ToolRes): string =>
    String((r.content?.[0] as { text?: string } | undefined)?.text ?? '');

  const tools = async () => {
    const { registerQuireMcp } = await import('./server');
    return connectMcp(registerQuireMcp);
  };

  async function call(
    client: Awaited<ReturnType<typeof tools>>,
    name: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<ToolRes> {
    const res = (await client.callTool({ name: toolName, arguments: args })) as ToolRes;
    // The normalizer throws on ids it was not told about: register the created test before normalizing.
    if (name === 'create_test') ids['quick-test'] = (JSON.parse(textOf(res)) as { testId: string }).testId;
    const ctx = ctxFor(name);
    await expectGolden(golden(), name, {
      request: { method: 'tools/call', name: toolName, arguments: normalize(args, ctx) },
      response: goldenResult(res, ctx, 0),
    });
    return res;
  }

  it('records every step', async () => {
    const client = await tools();
    const questions = [
      {
        type: 'recall',
        prompt: 'State the definition of a synthetic widget.',
        modelAnswer: 'A widget is a synthetic object with a name.',
        concept: 'widget',
      },
      {
        type: 'classify',
        prompt: 'Every widget has a name.',
        choices: ['Yes', 'No'],
        modelAnswer: 'True: the definition requires a name.',
        concept: 'widget',
      },
    ];

    const created = await call(client, 'create_test', 'create_test', {
      course: courseSlug,
      title: 'Synthetic widgets',
      sessionNumbers: [1],
      questions,
    });
    expect(created.isError).toBeUndefined();
    const testId = ids['quick-test'] as string;

    const unlearned = await call(client, 'create_test.unlearned-session', 'create_test', {
      course: courseSlug,
      title: 'Too early',
      sessionNumbers: [2],
      questions,
    });
    expect(unlearned.isError).toBe(true);
    const researchCreate = await call(client, 'create_test.research-slug', 'create_test', {
      course: researchSlug,
      title: 'Not a course',
      questions,
    });
    expect(researchCreate.isError).toBe(true);

    const none = await call(client, 'get_test_submission.none', 'get_test_submission', {
      course: courseSlug,
    });
    expect(none.isError).toBe(true);

    const { db } = await import('@/db/client');
    const { testQuestions } = await import('@/db/schema');
    const { submitQuickTest } = await import('@/lib/test-submissions');
    const qs = await db
      .select()
      .from(testQuestions)
      .where(eq(testQuestions.testId, testId))
      .orderBy(asc(testQuestions.n));
    await submitQuickTest({
      projectId: ids.course as string,
      testId,
      login: `golden-user-${RUN}`,
      answers: [
        { questionId: qs[0]!.id, answer: 'A widget is an object.', choice: null },
        { questionId: qs[1]!.id, answer: 'It must have a name.', choice: 'True' },
      ],
    });
    const got = await call(client, 'get_test_submission', 'get_test_submission', { course: courseSlug });
    expect(got.isError).toBeUndefined();
    const researchGet = await call(client, 'get_test_submission.research-slug', 'get_test_submission', {
      course: researchSlug,
    });
    expect(researchGet.isError).toBe(true);

    const entry = (n: number, verdict: string, score: number) => ({
      n,
      verdict,
      score,
      comment: `Comment on question ${n}.`,
      fix: n === 1 ? 'Mention the name.' : '',
    });
    const mismatch = await call(client, 'post_test_feedback.count-mismatch', 'post_test_feedback', {
      course: courseSlug,
      testId,
      overall: 'Partial.',
      feedback: [entry(1, 'partial', 3)],
    });
    expect(mismatch.isError).toBe(true);
    const feedback = {
      course: courseSlug,
      testId,
      overall: 'Good grasp of the basics.',
      feedback: [entry(1, 'partial', 3), entry(2, 'correct', 5)],
    };
    const posted = await call(client, 'post_test_feedback', 'post_test_feedback', feedback);
    expect(posted.isError).toBeUndefined();
    const again = await call(client, 'post_test_feedback.double-post', 'post_test_feedback', feedback);
    expect(again.isError).toBe(true);
    const researchPost = await call(client, 'post_test_feedback.research-slug', 'post_test_feedback', {
      ...feedback,
      course: researchSlug,
    });
    expect(researchPost.isError).toBe(true);

    await assertNoStale(golden().dir, STEPS);
  });
});
