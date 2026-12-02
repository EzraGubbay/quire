// @vitest-environment node
// Golden transcripts of get_file in v2 mode ("Text for Claude" = the new extraction) against a seeded, synthetic
// course, through the real SDK over an in-memory transport. Opt-in, like the other db.integration tests, and ONLY
// against a throwaway database:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run golden.v2
// Regenerate with UPDATE_GOLDENS=1 and review the diff.
//
// The mode is MOCKED, never written: the settings row is shared by every db.integration file, and files run in
// parallel. The extraction rows are written for this run's own documents only.
//
// Beside the new `course-v2` goldens, this file also compares output with the COMMITTED legacy goldens: with the
// mode back at legacy (and v2 rows present) the course text must be byte-identical to `course/`, and a research
// read in v2 mode must be byte-identical to `research/` (the research server never reads the setting).
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  assertNoStale,
  connectMcp,
  expectGolden,
  type GoldenDir,
  goldenDirs,
  goldenResult,
  type NormCtx,
  normalize,
  pinEnv,
} from '@/lib/testing/mcp-golden';
import { tinyPdf } from '@/lib/testing/tiny-pdf';
import {
  EMU_PER_INCH,
  escapeXml,
  para,
  pic,
  run as pptxRun,
  sp,
  type TinyBox,
  tinyPptx,
} from '@/lib/testing/tiny-pptx';

const mode = vi.hoisted(() => ({ v: 'v2' as 'v2' | 'legacy', reads: 0 }));
vi.mock('@/core/extraction/settings', async (orig) => ({
  ...(await orig<typeof import('@/core/extraction/settings')>()),
  getExtractionMcpMode: async () => {
    mode.reads++;
    return mode.v;
  },
}));
vi.mock('next/server', () => ({ after: vi.fn() }));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const tmp = run ? await mkdtemp(path.join(os.tmpdir(), 'quire-mcp-golden-v2-')) : '';
if (run) {
  process.env.FILES_DIR = tmp;
  pinEnv();
}

const golden = (server: 'course' | 'course-v2' | 'research'): GoldenDir =>
  goldenDirs(import.meta.url, server);

type Seed = Awaited<ReturnType<typeof import('@/lib/testing/seed-course')['seedGolden']>>;
let seed: Seed;

// Slides of the synthetic deck. The PDF pages below say something else on purpose, so legacy and v2 differ.
const IN = EMU_PER_INCH;
const bx = (x: number, y: number, cx = 8 * IN, cy = IN): TinyBox => ({ x, y, cx, cy });
const mr = (t: string) => `<m:r><m:t xml:space="preserve">${escapeXml(t)}</m:t></m:r>`;
const eq = (omml: string) =>
  `<mc:AlternateContent><mc:Choice Requires="a14"><a14:m>${omml}</a14:m></mc:Choice><mc:Fallback>${pptxRun('FALLBACK')}</mc:Fallback></mc:AlternateContent>`;
const bigO = `<m:oMath>${mr('O')}<m:d><m:e>${mr('n·')}<m:d><m:e>${mr('N+M')}</m:e></m:d></m:e></m:d></m:oMath>`;
const frac = (n: string, d: string) => `<m:f><m:num>${mr(n)}</m:num><m:den>${mr(d)}</m:den></m:f>`;
const halves = `<m:oMathPara><m:oMath>${frac('n', '2')}${mr(' + ')}${frac('n', '4')}</m:oMath></m:oMathPara>`;
const title = (t: string) => sp([para(t)], { ph: { type: 'title' }, box: bx(0, 0) });
const HEBREW_TITLE = 'מיון מהיר – Quicksort';
const HEBREW_LINE = 'המערך ממוין עם pivot בכל שלב';
const deckSlides = () => [
  {
    shapes: [
      title('Complexity'),
      sp([para([pptxRun('Cost is '), eq(bigO), pptxRun(' in the worst case')])], { box: bx(0, 2 * IN) }),
    ],
  },
  {
    shapes: [
      title(HEBREW_TITLE),
      sp([para([pptxRun('המערך ממוין עם '), pptxRun('pivot'), pptxRun(' בכל שלב')], { rtl: true })], {
        box: bx(0, 2 * IN),
      }),
      pic({ x: 0, y: 3 * IN, cx: 4 * IN, cy: 3 * IN }),
    ],
  },
  {
    shapes: [
      title('Code'),
      sp([para('int *p = &x;')], { box: bx(0, 2 * IN) }),
      sp([para([eq(halves)])], { box: bx(0, 3 * IN) }),
      sp([para([pptxRun('2', { baseline: 30000 }), pptxRun('Break the problem')])], { box: bx(0, 4 * IN) }),
    ],
  },
];
const deckPdf = () =>
  tinyPdf(
    ['Legacy text one', 'Legacy text two', 'Legacy text three'].map((glyphs) => ({
      runs: [{ font: 'body', size: 10, x: 50, y: 780, glyphs }],
    })),
  );

describe.skipIf(!run)('MCP golden transcripts, v2 mode (integration)', () => {
  const docIds: string[] = [];

  async function runExtract(documentId: string) {
    const { createExtractHandler } = await import('@/core/extraction/job');
    const { extractDeps } = await import('@/lib/extraction-job');
    const handler = createExtractHandler({ ...extractDeps(), cooldownMs: 0 });
    await handler(
      { payload: { documentId, requestedBy: 'system' } } as never,
      { signal: new AbortController().signal } as never,
    );
  }

  beforeAll(async () => {
    const { seedGolden } = await import('@/lib/testing/seed-course');
    seed = await seedGolden(RUN);
    const { attachPdf, createDeckDocument } = await import('@/lib/documents');
    const deck = await createDeckDocument(seed.course.id, {
      fileName: 'lecture-3.pptx',
      data: tinyPptx(deckSlides()),
      title: 'Lecture 3 deck',
    });
    seed.ids['v2-deck'] = deck.id;
    docIds.push(deck.id);
    await attachPdf(seed.course.id, deck.id, deckPdf());
    await runExtract(deck.id);
    // The seeded PDF-only lecture gets pdf-v2 rows; the recitation deck is left without any.
    await runExtract(seed.ids['lecture-deck'] as string);
  });
  afterAll(async () => {
    if (seed) {
      const { db } = await import('@/db/client');
      const { documents, jobs } = await import('@/db/schema');
      const { eq, sql } = await import('drizzle-orm');
      // The deck is created after seedGolden listed its documents: remove its own jobs here.
      await db.delete(jobs).where(
        sql`${jobs.type} = 'extract' and ${jobs.payload}->>'documentId' in (${sql.join(
          docIds.map((d) => sql`${d}`),
          sql`, `,
        )})`,
      );
      await seed.cleanup();
      const left = await db
        .select({ id: documents.id })
        .from(documents)
        .where(eq(documents.id, docIds[0] as string));
      expect(left).toEqual([]);
    }
    await rm(tmp, { recursive: true, force: true });
    const { getSql } = await import('@/db/client');
    await getSql().end();
  });

  const ctxFor = (step: string): NormCtx => ({
    ids: seed.ids,
    slugs: { [seed.course.slug]: 'course', [seed.research.slug]: 'research' },
    run: RUN,
    filesDir: tmp,
    step,
  });

  type ToolRes = { content?: unknown[]; isError?: boolean };
  const textOf = (r: ToolRes): string =>
    String((r.content?.[0] as { text?: string } | undefined)?.text ?? '');

  async function tool(
    client: Client,
    dir: 'course' | 'course-v2' | 'research',
    name: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<ToolRes> {
    const res = (await client.callTool({ name: toolName, arguments: args })) as ToolRes;
    const ctx = ctxFor(name);
    await expectGolden(golden(dir), name, {
      request: { method: 'tools/call', name: toolName, arguments: normalize(args, ctx) },
      response: goldenResult(res, ctx, 0),
    });
    return res;
  }

  async function resourceRead(client: Client, name: string, uri: string) {
    const res = await client.readResource({ uri });
    const ctx = ctxFor(name);
    await expectGolden(golden('course-v2'), name, {
      request: { method: 'resources/read', uri: normalize(uri, ctx) },
      response: goldenResult(res as { contents: unknown[] }, ctx, 0),
    });
  }

  const V2_STEPS = [
    'get_file.v2-deck.text',
    'get_file.v2-deck.pages-3',
    'resources.read.v2-deck',
    'get_file.lecture.text',
    'get_file.recitation.text',
    'get_file.v2-deck.legacy',
  ];

  it('course get_file serves the new extraction, with legacy fallback and toggle-back', async () => {
    const { registerQuireMcp } = await import('./server');
    const client = await connectMcp(registerQuireMcp);
    const slug = seed.course.slug;
    const id = seed.ids;
    const f = (name: string, extra: Record<string, unknown> = {}) => ({
      course: slug,
      fileId: id[name],
      ...extra,
    });
    mode.v = 'v2';

    const deck = await tool(client, 'course-v2', 'get_file.v2-deck.text', 'get_file', f('v2-deck'));
    const text = textOf(deck);
    expect(text).toContain('O(n·(N+M))');
    expect(text).toContain('*p');
    expect(text).toContain('n/2 + n/4');
    expect(text).toContain(HEBREW_LINE);
    expect(text).toContain(`--- Page 2 · ${HEBREW_TITLE} [figure: get_page_images pages=2] ---`);
    expect(text).toContain('--- Page 1 · Complexity ---');
    expect(text).toContain('[2] Break the problem');
    expect(text).not.toMatch(/[A-Za-z]\^2/);
    expect(text).not.toContain('Legacy text');
    await tool(client, 'course-v2', 'get_file.v2-deck.pages-3', 'get_file', f('v2-deck', { pages: '3' }));
    await resourceRead(client, 'resources.read.v2-deck', `quire://course/${slug}/file/${id['v2-deck']}`);
    const lecture = await tool(client, 'course-v2', 'get_file.lecture.text', 'get_file', f('lecture-deck'));
    expect(textOf(lecture)).toContain('--- Page 1 ---');
    // No extraction rows: served by the legacy path, plain headers.
    const recitation = await tool(
      client,
      'course-v2',
      'get_file.recitation.text',
      'get_file',
      f('recitation-deck'),
    );
    expect(textOf(recitation)).toContain('--- Page 1 ---\nRecitation one warm-up');

    // Toggle back: the same deck now reads the PDF text, and the committed legacy goldens still hold.
    mode.v = 'legacy';
    const back = await tool(client, 'course-v2', 'get_file.v2-deck.legacy', 'get_file', f('v2-deck'));
    expect(textOf(back)).toContain('Legacy text one');
    expect(textOf(back)).not.toContain('Complexity');
    await tool(client, 'course', 'get_file.lecture.text', 'get_file', f('lecture-deck'));
    await tool(
      client,
      'course',
      'get_file.lecture.pages-2_4',
      'get_file',
      f('lecture-deck', { pages: '2,4' }),
    );

    await assertNoStale(golden('course-v2').dir, V2_STEPS);
  });

  it('research get_file is legacy in v2 mode and never reads the setting', async () => {
    const { registerQuireResearchMcp } = await import('@/lib/mcp-research/server');
    const client = await connectMcp(registerQuireResearchMcp);
    mode.v = 'v2';
    const before = mode.reads;
    await tool(client, 'research', 'get_file.paper.text', 'get_file', {
      project: seed.research.slug,
      fileId: seed.ids.paper,
    });
    expect(mode.reads, 'the research server must not read extraction.mcp').toBe(before);
  });
});
