// @vitest-environment node
// Failed chat turns keep their kind and retryable flag, against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { db, getSql } from '@/db/client';
import { type Project, projects } from '@/db/schema';
import { BudgetError, ProviderError } from '@/lib/ai/answer';
import { addMessage, createThread, listMessages } from './chat';
import { startChatTurn } from './chat-turn';
import { toMessage } from './mobile/chat';

// Keep the real error classes; only the model call is replaced, so a turn fails the way a real one would.
const failure = vi.hoisted(() => ({ next: undefined as unknown }));
vi.mock('@/lib/ai/answer', async (orig) => ({
  ...(await orig<typeof import('@/lib/ai/answer')>()),
  answer: async () => {
    throw failure.next;
  },
}));

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newProject(): Promise<Project> {
  const [p] = await db
    .insert(projects)
    .values({ slug: `chat-turn-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}
async function newThread() {
  return createThread((await newProject()).id);
}

describe.skipIf(!run)('failed chat turn persistence (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('round-trips errorKind and errorRetryable on a failed assistant row', async () => {
    const t = await newThread();
    await addMessage(t.id, { role: 'user', content: 'q' });
    await addMessage(t.id, {
      role: 'assistant',
      content: '',
      error: 'budget reached',
      errorKind: 'budget',
      errorRetryable: false,
    });
    const last = (await listMessages(t.id)).at(-1);
    expect(last).toMatchObject({ error: 'budget reached', errorKind: 'budget', errorRetryable: false });
  });

  it('reads null kind and retryable back on rows written without them', async () => {
    const t = await newThread();
    await addMessage(t.id, { role: 'assistant', content: 'a', error: 'old failure' });
    await addMessage(t.id, { role: 'user', content: 'ok' });
    for (const m of await listMessages(t.id)) {
      expect(m.errorKind).toBeNull();
      expect(m.errorRetryable).toBeNull();
    }
  });

  it('a failed turn stores its kind and retryable', async () => {
    const cases: Array<[unknown, string, boolean]> = [
      [
        new BudgetError(
          {
            monthToDate: 25,
            cap: 25,
            fraction: 1,
            state: 'capped',
            resetsOn: '1 Dec',
            byTask: [],
            byDay: [],
          },
          0.1,
        ),
        'budget',
        false,
      ],
      [new ProviderError('slow down', 'rate_limit', 429), 'rate_limit', true],
    ];
    for (const [err, kind, retryable] of cases) {
      failure.next = err;
      const project = await newProject();
      const thread = await createThread(project.id);
      const stream = await startChatTurn({ project, thread, input: { question: 'why?' } });
      await new Response(stream).text();
      const last = (await listMessages(thread.id)).at(-1);
      expect(last).toMatchObject({
        role: 'assistant',
        error: (err as Error).message,
        errorKind: kind,
        errorRetryable: retryable,
      });
      // The mobile history reports the same failure; the user row has none.
      const wire = (await listMessages(thread.id)).map(toMessage);
      expect(wire.at(-1)?.failure).toMatchObject({ message: (err as Error).message, retryable, kind });
      expect(wire.slice(0, -1).every((m) => m.failure === null)).toBe(true);
    }
  });
});
