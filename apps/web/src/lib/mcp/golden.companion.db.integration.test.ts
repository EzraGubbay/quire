// @vitest-environment node
// Golden transcripts of put_session_companion and get_session_companion against a seeded, synthetic course and
// research project, through the real SDK over an in-memory transport. Opt-in, and ONLY against a throwaway
// database:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run golden.companion
// Regenerate with UPDATE_GOLDENS=1 and review the diff.
//
// It runs in the parallel lane: both tools address one course, so no other file's rows are listed or touched. The
// writes are to this run's own sessions, and both projects are deleted afterwards (cascade).
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  assertNoStale,
  connectMcp,
  expectGolden,
  goldenDirs,
  goldenResult,
  MISSING_ID,
  type NormCtx,
  normalize,
  pinEnv,
} from '@/lib/testing/mcp-golden';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const tmp = run ? await mkdtemp(path.join(os.tmpdir(), 'quire-mcp-golden-companion-')) : '';
if (run) {
  process.env.FILES_DIR = tmp;
  pinEnv();
}

const golden = goldenDirs(import.meta.url, 'course-companion');

describe.skipIf(!run)('MCP golden transcripts, session companion tools (integration)', () => {
  const ids: Record<string, string> = {};
  const slugs: Record<string, string> = {};
  const projectIds: string[] = [];

  beforeAll(async () => {
    const { createCourse, createProject } = await import('@/lib/projects');
    const { createSession } = await import('@/lib/sessions');
    const { createMarkdownDocument } = await import('@/lib/documents');
    const course = await createCourse({
      name: `Companion Course ${RUN}`,
      description: 'Synthetic course for the session companion goldens',
      type: 'mixed',
      code: 'CC101',
      semester: '2026A',
      links: [],
    });
    const research = await createProject({
      name: `Companion Research ${RUN}`,
      description: 'Synthetic research project',
    });
    projectIds.push(course.id, research.id);
    ids.course = course.id;
    ids.research = research.id;
    slugs[course.slug] = 'course';
    slugs[research.slug] = 'research';
    ids.lecture1 = (await createSession(course.id, { kind: 'lecture', number: 1, title: 'Recursion' })).id;
    ids.lecture2 = (await createSession(course.id, { kind: 'lecture', number: 2, title: 'Sorting' })).id;
    ids.recitation1a = (
      await createSession(course.id, { kind: 'recitation', number: 1, title: 'Warm-up' })
    ).id;
    ids.recitation1b = (
      await createSession(course.id, { kind: 'recitation', number: 1, title: 'Warm-up copy' })
    ).id;
    ids.summary = (await createMarkdownDocument(course.id, 'Summary', '# Summary\n\nSynthetic.\n', null)).id;
    courseSlug = course.slug;
    researchSlug = research.slug;
  });
  let courseSlug = '';
  let researchSlug = '';

  afterAll(async () => {
    const { db, getSql } = await import('@/db/client');
    const { projects } = await import('@/db/schema');
    if (projectIds.length) await db.delete(projects).where(inArray(projects.id, projectIds));
    await rm(tmp, { recursive: true, force: true });
    await getSql().end();
  });

  const ctxFor = (step: string): NormCtx => ({ ids, slugs, run: RUN, filesDir: tmp, step });
  type ToolRes = { content?: unknown[]; isError?: boolean };
  const textOf = (r: ToolRes): string =>
    String((r.content?.[0] as { text?: string } | undefined)?.text ?? '');

  const STEPS: string[] = [];
  async function tool(
    client: Client,
    name: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<ToolRes> {
    STEPS.push(name);
    const res = (await client.callTool({ name: toolName, arguments: args })) as ToolRes;
    const ctx = ctxFor(name);
    await expectGolden(golden, name, {
      request: { method: 'tools/call', name: toolName, arguments: normalize(args, ctx) },
      response: goldenResult(res, ctx, 0),
    });
    return res;
  }

  it('covers every put and get case', async () => {
    const { registerQuireMcp } = await import('./server');
    const client = await connectMcp(registerQuireMcp);
    const lecture1 = { kind: 'lecture', number: 1 };
    const ok = { course: courseSlug, session: lecture1 };
    const q = (...text: string[]) => text.map((t, i) => ({ q: t, prediction: i === 0 }));
    const questions = q(
      'What is the base case?',
      'Why does it terminate?',
      'What is the cost?',
      'Where does it fail?',
    );
    const chapter = (start: number, end: number, label: string, action: string, summary: string) => ({
      start,
      end,
      label,
      action,
      summary,
    });

    await tool(client, 'get_session_companion.empty', 'get_session_companion', ok);

    const put = await tool(client, 'put_session_companion', 'put_session_companion', {
      ...ok,
      recordingUrl: 'https://video.example.com/lecture-1',
      preQuestions: questions,
      chapters: [
        chapter(600, 900, 'proof', 'try-first', 'Proof of termination'),
        {
          ...chapter(0, 300, 'recap', 'skip', 'Recap of the last lecture'),
          refs: [{ fileId: ids.summary, page: 3 }],
        },
        chapter(300, 600, 'new-idea', '1.5x', 'חזרה על recursion'),
      ],
    });
    expect(put.isError).toBeUndefined();

    const bad = (name: string, extra: Record<string, unknown>, text: RegExp) =>
      tool(client, name, 'put_session_companion', { ...ok, ...extra }).then((r) => {
        expect(r.isError, name).toBe(true);
        expect(textOf(r), name).toMatch(text);
      });
    await bad(
      'put_session_companion.overlap',
      { chapters: [chapter(0, 800, 'recap', 'skip', 'One'), chapter(750, 900, 'proof', 'skip', 'Two')] },
      /starts before the previous chapter ends/,
    );
    await bad('put_session_companion.http-url', { recordingUrl: 'http://video.example.com/x' }, /https:\/\//);
    await bad('put_session_companion.javascript-url', { recordingUrl: 'javascript:alert(1)' }, /https:\/\//);
    await bad('put_session_companion.two-questions', { preQuestions: q('One?', 'Two?') }, /three to five/);
    await bad(
      'put_session_companion.no-prediction',
      { preQuestions: ['One?', 'Two?', 'Three?'].map((t) => ({ q: t, prediction: false })) },
      /at least one with prediction true/,
    );
    await bad(
      'put_session_companion.unknown-ref',
      { chapters: [{ ...chapter(0, 60, 'recap', 'skip', 'Ref'), refs: [{ fileId: MISSING_ID, page: 1 }] }] },
      /is not a file of course/,
    );
    await bad(
      'put_session_companion.missing-session',
      { session: { kind: 'lecture', number: 9 } },
      /No lecture 9/,
    );
    await bad(
      'put_session_companion.duplicate-session',
      { session: { kind: 'recitation', number: 1 }, recordingUrl: null },
      /has 2 recitations numbered 1/,
    );
    await bad('put_session_companion.research-slug', { course: researchSlug }, /No course found for/);
    await bad('put_session_companion.no-fields', {}, /Nothing to change/);

    // The student answers question 1 in the app; a put that changes only question 2 keeps it, one that changes
    // question 1 drops it and says so.
    const { db } = await import('@/db/client');
    const { sessionCompanions } = await import('@/db/schema');
    const stored = (
      await db
        .select()
        .from(sessionCompanions)
        .where(eq(sessionCompanions.sessionId, ids.lecture1 as string))
    )[0];
    const withAnswer = (stored?.preQuestions ?? []).map((p, i) =>
      i === 0 ? { ...p, answer: 'A base case of one.' } : p,
    );
    await db
      .update(sessionCompanions)
      .set({ preQuestions: withAnswer })
      .where(eq(sessionCompanions.sessionId, ids.lecture1 as string));

    const keep = await tool(client, 'put_session_companion.keep-answers', 'put_session_companion', {
      ...ok,
      preQuestions: q(
        'What is the base case?',
        'Why does it end?',
        'What is the cost?',
        'Where does it fail?',
      ),
    });
    expect(textOf(keep)).toContain('A base case of one.');
    expect(textOf(keep)).not.toContain('notice');
    const drop = await tool(client, 'put_session_companion.drop-answer', 'put_session_companion', {
      ...ok,
      preQuestions: q(
        'What is the stopping rule?',
        'Why does it end?',
        'What is the cost?',
        'Where does it fail?',
      ),
    });
    expect(textOf(drop)).toContain('1 answer was dropped');

    const got = await tool(client, 'get_session_companion', 'get_session_companion', ok);
    expect(textOf(got)).toContain('"start": 0');

    const rUuid = await tool(client, 'get_session_companion.research-uuid', 'get_session_companion', {
      course: ids.research,
      session: lecture1,
    });
    expect(rUuid.isError).toBe(true);

    await tool(client, 'put_session_companion.clear-url', 'put_session_companion', {
      ...ok,
      recordingUrl: null,
    });

    await assertNoStale(golden.dir, STEPS);
  });
});
