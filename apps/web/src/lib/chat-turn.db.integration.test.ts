// @vitest-environment node
// Failed chat turns keep their kind and retryable flag, against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { isTurnClaimed, turnToken } from '@/core/chat/idempotency';
import { db, getSql } from '@/db/client';
import { type Project, projects } from '@/db/schema';
import { BudgetError, ProviderError } from '@/lib/ai/answer';
import { addMessage, createThread, listMessages } from './chat';
import { startChatTurn } from './chat-turn';
import { toMessage } from './mobile/chat';

// Keep the real error classes; only the model call is replaced, so a turn fails the way a real one would.
// `calls` counts model calls; `gate`, when set, holds the call open until it resolves; with no `next`, it answers.
const failure = vi.hoisted(() => ({
  next: undefined as unknown,
  calls: 0,
  gate: undefined as Promise<void> | undefined,
}));
vi.mock('@/lib/ai/answer', async (orig) => ({
  ...(await orig<typeof import('@/lib/ai/answer')>()),
  answer: async () => {
    failure.calls++;
    if (failure.gate) await failure.gate;
    if (failure.next !== undefined) throw failure.next;
    return {
      text: 'the answer',
      citations: [],
      model: 'm',
      usage: { input: 1, cached: 0, output: 2 },
      costUsd: 0.01,
    };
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
      const turn = await startChatTurn({ project, thread, input: { question: 'why?' } });
      if (turn.kind !== 'stream') throw new Error(`unexpected ${turn.kind}`);
      await new Response(turn.stream).text();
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

  describe('idempotent keyed turns', () => {
    const reset = () => {
      failure.next = undefined;
      failure.calls = 0;
      failure.gate = undefined;
    };
    const gated = () => {
      let open: () => void = () => {};
      failure.gate = new Promise<void>((r) => {
        open = r;
      });
      return open;
    };
    async function drain(r: Awaited<ReturnType<typeof startChatTurn>>) {
      if (r.kind !== 'stream') throw new Error(`unexpected ${r.kind}`);
      const text = await new Response(r.stream).text();
      return text
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { type: string; message?: { id: string } });
    }
    const users = (threadId: string) =>
      listMessages(threadId).then((ms) => ms.filter((m) => m.role === 'user'));

    it('stores the key on the question and its answer, and releases the claim when done', async () => {
      reset();
      const project = await newProject();
      const thread = await createThread(project.id);
      const r = await startChatTurn({ project, thread, input: { question: 'q', clientKey: 'K1' } });
      await drain(r);
      const ms = await listMessages(thread.id);
      expect(ms.map((m) => [m.role, m.clientKey])).toEqual([
        ['user', 'K1'],
        ['assistant', 'K1'],
      ]);
      expect(isTurnClaimed(turnToken(ms[0]?.id ?? ''))).toBe(false);
    });

    it('race: two concurrent identical keyed turns make one question and one model call', async () => {
      reset();
      const project = await newProject();
      const thread = await createThread(project.id);
      const open = gated();
      const input = { question: 'q', clientKey: 'RACE' };
      const [a, b] = await Promise.all([
        startChatTurn({ project, thread, input }),
        startChatTurn({ project, thread, input }),
      ]);
      expect([a.kind, b.kind].sort()).toEqual(['busy', 'stream']);
      const live = a.kind === 'stream' ? a : b;
      await vi.waitFor(() => expect(failure.calls).toBe(1));
      open();
      const events = await drain(live);
      expect(events.map((e) => e.type)).toEqual(['user', 'done']);
      expect(await users(thread.id)).toHaveLength(1);
      expect(failure.calls).toBe(1);

      const again = await startChatTurn({ project, thread, input });
      expect(again).toMatchObject({ kind: 'stream', replayed: true });
      const replay = await drain(again);
      expect(replay.map((e) => e.type)).toEqual(['user', 'done']);
      const ms = await listMessages(thread.id);
      expect(replay.map((e) => e.message?.id)).toEqual([ms[0]?.id, ms[1]?.id]);
      expect(ms).toHaveLength(2);
      expect(failure.calls).toBe(1);
    });

    it('a failed keyed turn re-runs for the same question and drops the failed stub', async () => {
      reset();
      const project = await newProject();
      const thread = await createThread(project.id);
      failure.next = new ProviderError('boom', 'other', 500);
      const input = { question: 'q', clientKey: 'FAIL' };
      await drain(await startChatTurn({ project, thread, input }));
      expect((await listMessages(thread.id)).at(-1)?.error).toBe('boom');
      failure.next = undefined;
      const r = await startChatTurn({ project, thread, input });
      expect(r).toMatchObject({ kind: 'stream', replayed: false });
      await drain(r);
      const ms = await listMessages(thread.id);
      expect(ms.map((m) => [m.role, m.error ?? null, m.clientKey])).toEqual([
        ['user', null, 'FAIL'],
        ['assistant', null, 'FAIL'],
      ]);
      expect(failure.calls).toBe(2);
    });

    it('an abandoned keyed turn (question, no answer, no live claim) re-runs without a new question', async () => {
      reset();
      const project = await newProject();
      const thread = await createThread(project.id);
      await addMessage(thread.id, { role: 'user', content: 'q', clientKey: 'GONE' });
      await drain(await startChatTurn({ project, thread, input: { question: 'q', clientKey: 'GONE' } }));
      expect(await users(thread.id)).toHaveLength(1);
      expect(failure.calls).toBe(1);
    });

    it('refuses a failed turn that is no longer last, and a key reused for another question', async () => {
      reset();
      const project = await newProject();
      const thread = await createThread(project.id);
      failure.next = new ProviderError('boom', 'other', 500);
      await drain(await startChatTurn({ project, thread, input: { question: 'q1', clientKey: 'OLD' } }));
      failure.next = undefined;
      await drain(await startChatTurn({ project, thread, input: { question: 'q2', clientKey: 'NEW' } }));
      const calls = failure.calls;
      const rows = (await listMessages(thread.id)).length;
      expect(await startChatTurn({ project, thread, input: { question: 'q1', clientKey: 'OLD' } })).toEqual({
        kind: 'not-last',
      });
      expect(
        await startChatTurn({ project, thread, input: { question: 'other', clientKey: 'NEW' } }),
      ).toEqual({
        kind: 'key-reused',
      });
      expect(failure.calls).toBe(calls);
      expect(await listMessages(thread.id)).toHaveLength(rows);
    });

    it('a retry of a running turn is busy; after it finishes the retry re-runs as before', async () => {
      reset();
      const project = await newProject();
      const thread = await createThread(project.id);
      const open = gated();
      const live = await startChatTurn({ project, thread, input: { question: 'q' } });
      expect(await startChatTurn({ project, thread, input: { retry: true } })).toEqual({ kind: 'busy' });
      open();
      await drain(live);
      failure.gate = undefined;
      await drain(await startChatTurn({ project, thread, input: { retry: true } }));
      expect(await users(thread.id)).toHaveLength(1);
      expect(failure.calls).toBe(2);
    });

    it('a web retry of a keyed failed turn keeps the key, so a later keyed replay finds the answer', async () => {
      reset();
      const project = await newProject();
      const thread = await createThread(project.id);
      failure.next = new ProviderError('boom', 'other', 500);
      const input = { question: 'q', clientKey: 'WEB' };
      await drain(await startChatTurn({ project, thread, input }));
      failure.next = undefined;
      await drain(await startChatTurn({ project, thread, input: { retry: true } }));
      const calls = failure.calls;
      const r = await startChatTurn({ project, thread, input });
      expect(r).toMatchObject({ kind: 'stream', replayed: true });
      await drain(r);
      expect(failure.calls).toBe(calls);
    });
  });
});
