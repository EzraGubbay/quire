// @vitest-environment node
// The idempotent postMessage route against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// The model call is a counter behind a gate; device auth and aiConfigured are mocked. Rows belong to a run-unique
// course project that is deleted afterwards (cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { chatMessages, projects } from '@/db/schema';
import { createThread } from '@/lib/chat';

const ai = vi.hoisted(() => ({ calls: 0, gate: undefined as Promise<void> | undefined }));
vi.mock('@/lib/ai/answer', async (orig) => ({
  ...(await orig<typeof import('@/lib/ai/answer')>()),
  answer: async () => {
    ai.calls++;
    if (ai.gate) await ai.gate;
    return {
      text: 'the answer',
      citations: [],
      model: 'm',
      usage: { input: 1, cached: 0, output: 2 },
      costUsd: 0.01,
    };
  },
}));
vi.mock('@/lib/ai/provider', () => ({ aiConfigured: () => true }));
vi.mock('@/lib/mobile/auth', () => ({
  authenticate: vi.fn(async () => ({ tokenId: 'tok-1', deviceName: 'Phone' })),
}));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

describe.skipIf(!run)('POST messages with an Idempotency-Key (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('two concurrent identical keyed POSTs: one 200 and one 429, one question row, one model call; then a replay', async () => {
    const { POST } = await import('./route');
    const [project] = await db
      .insert(projects)
      .values({ slug: `idem-route-${RUN}`, name: 'it', kind: 'course' })
      .returning();
    if (!project) throw new Error('no project');
    projectIds.push(project.id);
    const thread = await createThread(project.id);
    let open: () => void = () => {};
    ai.gate = new Promise<void>((r) => {
      open = r;
    });
    const post = async () =>
      (await POST(
        new Request('http://localhost/x', {
          method: 'POST',
          headers: {
            authorization: 'Bearer t',
            'content-type': 'application/json',
            'idempotency-key': 'route-race',
          },
          body: JSON.stringify({ question: 'What is convolution?' }),
        }),
        { params: Promise.resolve({ course: project.slug, threadId: thread.id }) },
      )) as Response;

    const [a, b] = await Promise.all([post(), post()]);
    expect([a.status, b.status].sort()).toEqual([200, 429]);
    const live = a.status === 200 ? a : b;
    const busy = a.status === 200 ? b : a;
    expect((await busy.json()).error).toMatchObject({ code: 'rate_limited', retryable: true });
    await vi.waitFor(() => expect(ai.calls).toBe(1));
    open();
    const events = (await live.text())
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(events.map((e) => e.type)).toEqual(['user', 'done']);

    const rows = await db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.threadId, thread.id))
      .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id));
    expect(rows.map((r) => [r.role, r.clientKey])).toEqual([
      ['user', 'route-race'],
      ['assistant', 'route-race'],
    ]);

    const replay = await post();
    expect(replay.status).toBe(200);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    const lines = (await replay.text())
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(lines.map((e) => e.type)).toEqual(['user', 'done']);
    expect(lines.map((e) => e.message.id)).toEqual(rows.map((r) => r.id));
    expect(ai.calls).toBe(1);
    expect(await db.select().from(chatMessages).where(eq(chatMessages.threadId, thread.id))).toHaveLength(2);
  });
});
