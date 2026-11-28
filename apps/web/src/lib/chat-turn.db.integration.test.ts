// @vitest-environment node
// Failed chat turns keep their kind and retryable flag, against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to a run-unique project and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { projects } from '@/db/schema';
import { addMessage, createThread, listMessages } from './chat';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newThread() {
  const [p] = await db
    .insert(projects)
    .values({ slug: `chat-turn-${RUN}-${projectIds.length}`, name: 'it', kind: 'course' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return createThread(p.id);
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
});
