// @vitest-environment node
// Golden transcripts of put_course_index and get_course_index against a synthetic course and a synthetic
// research project, through the real SDK over an in-memory transport. Opt-in, like the other db.integration
// tests, and ONLY against a throwaway database:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run golden.indexes
// Regenerate with UPDATE_GOLDENS=1 and review the diff.
//
// Parallel-lane safe: it creates its own run-unique projects, never writes the shared settings row, and removes
// both projects (the indexes cascade) at the end. Fixtures are synthetic and carry no file ids.
import { randomUUID } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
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

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
if (run) pinEnv();

const golden = goldenDirs(import.meta.url, 'course-indexes');

type Project = { id: string; slug: string };
let course: Project;
let research: Project;

const relations = (title = 'Alpha map') => ({
  nodes: [
    { id: 'a', label: 'Alpha', unit: 1, x: 0, y: 0 },
    { id: 'b', label: 'Beta', unit: 2, x: 120, y: 0 },
    { id: 'c', label: 'Gamma', unit: 3, x: 240, y: 0, body: 'Introduced after the marker.' },
  ],
  relations: [
    { id: 'r1', type: 'proved', unit: 2, nodes: ['a', 'b'], title, why: 'Alpha implies Beta.' },
    { id: 'r2', type: 'open', unit: 3, nodes: ['b', 'c'], title: 'Beta and Gamma', why: 'Not settled.' },
  ],
});

const STEPS = [
  'put_course_index.create',
  'put_course_index.unchanged',
  'put_course_index.invalid-data',
  'put_course_index.bad-key',
  'put_course_index.revision-missing-key',
  'put_course_index.replace',
  'put_course_index.stale-revision',
  'put_course_index.corrected',
  'put_course_index.research-slug',
  'put_course_index.missing-course',
  'get_course_index',
  'get_course_index.list',
  'get_course_index.missing-key',
  'get_course_index.research-slug',
];

describe.skipIf(!run)('MCP golden transcripts, course indexes (integration)', () => {
  beforeAll(async () => {
    const { createCourse, createProject, setLearnedThrough } = await import('@/lib/projects');
    course = await createCourse({
      name: `Golden Index Course ${RUN}`,
      description: 'Synthetic course for index goldens',
      type: 'mixed',
      code: 'GI101',
      semester: '2026A',
      links: [],
    });
    research = await createProject({
      name: `Golden Index Research ${RUN}`,
      description: 'Synthetic research project for index goldens',
    });
    await setLearnedThrough(course.id, 'lecture', 2);
  });

  afterAll(async () => {
    const { db, getSql } = await import('@/db/client');
    const { projects } = await import('@/db/schema');
    const { inArray } = await import('drizzle-orm');
    if (course) await db.delete(projects).where(inArray(projects.id, [course.id, research.id]));
    await getSql().end();
  });

  const ctxFor = (step: string): NormCtx => ({
    ids: { course: course.id, research: research.id },
    slugs: { [course.slug]: 'course', [research.slug]: 'research' },
    run: RUN,
    filesDir: '',
    step,
  });

  type ToolRes = { content?: unknown[]; isError?: boolean };
  const textOf = (r: ToolRes): string =>
    String((r.content?.[0] as { text?: string } | undefined)?.text ?? '');

  async function tool(client: Client, name: string, toolName: string, args: Record<string, unknown>) {
    const res = (await client.callTool({ name: toolName, arguments: args })) as ToolRes;
    const ctx = ctxFor(name);
    await expectGolden(golden, name, {
      request: { method: 'tools/call', name: toolName, arguments: normalize(args, ctx) },
      response: goldenResult(res, ctx, 0),
    });
    return res;
  }

  const rows = async () => {
    const { db } = await import('@/db/client');
    const { courseIndexes } = await import('@/db/schema');
    const { eq } = await import('drizzle-orm');
    return db
      .select({ key: courseIndexes.key, revision: courseIndexes.revision, draft: courseIndexes.draft })
      .from(courseIndexes)
      .where(eq(courseIndexes.projectId, course.id))
      .orderBy(courseIndexes.key);
  };

  it('puts, replaces, guards and reads a course index, and refuses research projects', async () => {
    const { registerQuireMcp } = await import('./server');
    const client = await connectMcp(registerQuireMcp);
    const base = { course: course.slug, key: 'alpha-map', kind: 'relations', title: 'Alpha map' };
    const put = (name: string, args: Record<string, unknown>) =>
      tool(client, `put_course_index.${name}`, 'put_course_index', args);
    const unchangedAfter = async (before: Awaited<ReturnType<typeof rows>>, res: ToolRes) => {
      expect(res.isError).toBe(true);
      expect(await rows()).toEqual(before);
    };

    const created = await put('create', { ...base, data: relations() });
    expect(textOf(created)).toContain('"status": "created"');
    expect(textOf(created)).toContain('"entries": 2');
    expect(await rows()).toEqual([{ key: 'alpha-map', revision: 1, draft: true }]);

    const same = await put('unchanged', { ...base, data: relations() });
    expect(textOf(same)).toContain('"status": "unchanged"');
    expect(await rows()).toEqual([{ key: 'alpha-map', revision: 1, draft: true }]);

    const before = await rows();
    const badData = relations();
    badData.relations[0]?.nodes.push('q');
    await unchangedAfter(before, await put('invalid-data', { ...base, data: badData }));
    await unchangedAfter(before, await put('bad-key', { ...base, key: 'Bad Key', data: relations() }));
    await unchangedAfter(
      before,
      await put('revision-missing-key', { ...base, key: 'other', revision: 1, data: relations() }),
    );

    const replaced = await put('replace', {
      ...base,
      title: 'Alpha map v2',
      revision: 1,
      data: relations('v2'),
    });
    expect(textOf(replaced)).toContain('"status": "replaced"');
    expect(textOf(replaced)).toContain('"revision": 2');
    expect(await rows()).toEqual([{ key: 'alpha-map', revision: 2, draft: true }]);

    const afterReplace = await rows();
    await unchangedAfter(
      afterReplace,
      await put('stale-revision', { ...base, title: 'Alpha map v3', revision: 1, data: relations('v3') }),
    );

    // The student accepted it in the app: draft goes false. A blind replace must now be refused.
    const { db } = await import('@/db/client');
    const { courseIndexes } = await import('@/db/schema');
    const { eq } = await import('drizzle-orm');
    await db.update(courseIndexes).set({ draft: false }).where(eq(courseIndexes.projectId, course.id));
    const accepted = await rows();
    await unchangedAfter(
      accepted,
      await put('corrected', { ...base, title: 'Alpha map v3', data: relations('v3') }),
    );

    const refused = 'No course found for';
    const res1 = await put('research-slug', { ...base, course: research.slug, data: relations() });
    expect(textOf(res1)).toContain(refused);
    await unchangedAfter(accepted, res1);
    await unchangedAfter(
      accepted,
      await put('missing-course', { ...base, course: `nope-${RUN}`, data: relations() }),
    );

    const got = await tool(client, 'get_course_index', 'get_course_index', {
      course: course.slug,
      key: 'alpha-map',
    });
    expect(textOf(got)).toContain('"beyondMarker"');
    expect(textOf(got)).toContain('Introduced after the marker.');
    await tool(client, 'get_course_index.list', 'get_course_index', { course: course.slug });
    const missing = await tool(client, 'get_course_index.missing-key', 'get_course_index', {
      course: course.slug,
      key: 'nope',
    });
    expect(missing.isError).toBe(true);
    const gr = await tool(client, 'get_course_index.research-slug', 'get_course_index', {
      course: research.slug,
    });
    expect(textOf(gr)).toContain(refused);

    await assertNoStale(golden.dir, [...STEPS]);
  });
});
