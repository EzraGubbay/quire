// @vitest-environment node
// Keyed chat questions against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { chatMessages, chatThreads, projects } from '@/db/schema';
import {
  decideKeyedTurn,
  findKeyedQuestion,
  isTurnClaimed,
  latestKeyedAnswer,
  releaseTurn,
  turnToken,
} from './idempotency';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newThread() {
  const [p] = await db
    .insert(projects)
    .values({ slug: `idem-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  const [t] = await db.insert(chatThreads).values({ projectId: p.id, title: 't' }).returning();
  if (!t) throw new Error('no thread');
  return t;
}
const rows = (threadId: string) =>
  db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.threadId, threadId))
    .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id));

describe.skipIf(!run)('keyed chat questions (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('two concurrent identical keyed decisions: one new question, one busy', async () => {
    const t = await newThread();
    const a = { threadId: t.id, question: 'q', key: 'K' };
    const res = await Promise.all([decideKeyedTurn(db, a), decideKeyedTurn(db, a)]);
    expect(res.map((r) => r.kind).sort()).toEqual(['busy', 'new']);
    const fresh = res.find((r) => r.kind === 'new');
    if (fresh?.kind !== 'new') throw new Error('no new');
    expect(fresh.first).toBe(true);
    expect(isTurnClaimed(fresh.token)).toBe(true);
    const all = await rows(t.id);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ role: 'user', clientKey: 'K' });
    releaseTurn(fresh.token);
  });

  it('the lookups see only the right rows, and the same key is independent per thread', async () => {
    const t1 = await newThread();
    const t2 = await newThread();
    const n1 = await decideKeyedTurn(db, { threadId: t1.id, question: 'q', key: 'K' });
    const n2 = await decideKeyedTurn(db, { threadId: t2.id, question: 'q', key: 'K' });
    expect([n1.kind, n2.kind]).toEqual(['new', 'new']);
    if (n1.kind !== 'new' || n2.kind !== 'new') throw new Error('not new');
    releaseTurn(n1.token);
    releaseTurn(n2.token);
    // Separate statements: a multi-row insert shares one transaction timestamp, so "newest" would be a tie.
    await db
      .insert(chatMessages)
      .values({ threadId: t1.id, role: 'assistant', content: 'old', error: 'x', clientKey: 'K' });
    await db
      .insert(chatMessages)
      .values({ threadId: t1.id, role: 'assistant', content: 'new', clientKey: 'K' });
    expect((await findKeyedQuestion(db, t1.id, 'K'))?.role).toBe('user');
    expect((await latestKeyedAnswer(db, t1.id, 'K'))?.content).toBe('new');
    expect(await findKeyedQuestion(db, t1.id, 'other')).toBeUndefined();
  });

  it('decides replay, re-run, key reuse and not-last from the stored rows', async () => {
    const t = await newThread();
    const first = await decideKeyedTurn(db, { threadId: t.id, question: 'q1', key: 'A' });
    if (first.kind !== 'new') throw new Error('not new');
    // still held by the live turn
    expect((await decideKeyedTurn(db, { threadId: t.id, question: 'q1', key: 'A' })).kind).toBe('busy');
    releaseTurn(first.token);
    // abandoned (no answer, no claim): re-run in place
    const rerun = await decideKeyedTurn(db, { threadId: t.id, question: 'q1', key: 'A' });
    expect(rerun.kind).toBe('rerun');
    if (rerun.kind !== 'rerun') throw new Error('not rerun');
    expect(rerun.user.id).toBe(first.user.id);
    expect(isTurnClaimed(turnToken(first.user.id))).toBe(true);
    releaseTurn(rerun.token);
    expect((await decideKeyedTurn(db, { threadId: t.id, question: 'other', key: 'A' })).kind).toBe(
      'key-reused',
    );
    // answered: replays
    await db
      .insert(chatMessages)
      .values({ threadId: t.id, role: 'assistant', content: 'a1', clientKey: 'A' });
    const replay = await decideKeyedTurn(db, { threadId: t.id, question: 'q1', key: 'A' });
    expect(replay).toMatchObject({ kind: 'replay', answer: { content: 'a1' } });
    // a later question makes an unanswered older one not re-runnable, but a completed one still replays
    const second = await decideKeyedTurn(db, { threadId: t.id, question: 'q2', key: 'B' });
    if (second.kind !== 'new') throw new Error('not new');
    expect(second.first).toBe(false);
    releaseTurn(second.token);
    await db.insert(chatMessages).values({
      threadId: t.id,
      role: 'assistant',
      content: '',
      error: 'boom',
      clientKey: 'B',
    });
    const third = await decideKeyedTurn(db, { threadId: t.id, question: 'q3', key: 'C' });
    if (third.kind !== 'new') throw new Error('not new');
    releaseTurn(third.token);
    expect((await decideKeyedTurn(db, { threadId: t.id, question: 'q2', key: 'B' })).kind).toBe('not-last');
    expect((await decideKeyedTurn(db, { threadId: t.id, question: 'q1', key: 'A' })).kind).toBe('replay');
  });
});
