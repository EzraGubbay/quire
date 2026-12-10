// @vitest-environment node
// getOrCreateDocumentThread against a real, migrated Postgres. Opt-in:
//   QUIRE_DB_TESTS=1 DATABASE_URL=postgres://… pnpm --filter web exec vitest run db.integration
// Every row belongs to run-unique projects and is deleted afterwards (the project cascade); never truncates.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { db, getSql } from '@/db/client';
import { chatThreads, documents, type Project, projects } from '@/db/schema';
import { addMessage, createThread } from '@/lib/chat';
import { findEmptyThread, getOrCreateDocumentThread } from './document-thread';

const run = process.env.QUIRE_DB_TESTS === '1' && !!process.env.DATABASE_URL;
const RUN = randomUUID().slice(0, 8);
const projectIds: string[] = [];

async function newProject(): Promise<Project> {
  const [p] = await db
    .insert(projects)
    .values({ slug: `doc-thread-${RUN}-${projectIds.length}`, name: 'it', kind: 'research' })
    .returning();
  if (!p) throw new Error('no project');
  projectIds.push(p.id);
  return p;
}
async function newDoc(projectId: string): Promise<string> {
  const [d] = await db
    .insert(documents)
    .values({ projectId, kind: 'markdown', title: 'd', markdownBody: 'x' })
    .returning();
  if (!d) throw new Error('no doc');
  return d.id;
}
const setUpdated = (id: string, at: Date) =>
  db.update(chatThreads).set({ updatedAt: at }).where(eq(chatThreads.id, id));
const rowsFor = (documentId: string) =>
  db.select().from(chatThreads).where(eq(chatThreads.documentId, documentId));
const ago = (ms: number) => new Date(Date.now() - ms);
const say = (threadId: string) => addMessage(threadId, { role: 'user', content: 'q' });

describe.skipIf(!run)('getOrCreateDocumentThread (integration)', () => {
  afterAll(async () => {
    for (const id of projectIds) await db.delete(projects).where(eq(projects.id, id));
    await getSql().end();
  });

  it('creates a default-mode document thread for a fresh document', async () => {
    const p = await newProject();
    const documentId = await newDoc(p.id);
    const r = await getOrCreateDocumentThread(db, { projectId: p.id, documentId });
    expect(r?.created).toBe(true);
    expect(r?.thread).toMatchObject({ documentId, mode: 'default', title: 'New chat', projectId: p.id });
    expect(await rowsFor(documentId)).toHaveLength(1);
  });

  it('reuses the empty thread and bumps updatedAt', async () => {
    const p = await newProject();
    const documentId = await newDoc(p.id);
    const first = await getOrCreateDocumentThread(db, { projectId: p.id, documentId });
    await setUpdated(first?.thread.id ?? '', ago(48 * 3600e3));
    const second = await getOrCreateDocumentThread(db, { projectId: p.id, documentId });
    expect(second?.created).toBe(false);
    expect(second?.thread.id).toBe(first?.thread.id);
    expect(second?.thread.updatedAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect(await rowsFor(documentId)).toHaveLength(1);
  });

  it('returns a non-empty thread without touching updatedAt', async () => {
    const p = await newProject();
    const documentId = await newDoc(p.id);
    const first = await getOrCreateDocumentThread(db, { projectId: p.id, documentId });
    const id = first?.thread.id ?? '';
    await say(id);
    const old = ago(48 * 3600e3);
    await setUpdated(id, old);
    const again = await getOrCreateDocumentThread(db, { projectId: p.id, documentId });
    expect(again?.created).toBe(false);
    expect(again?.thread.id).toBe(id);
    expect(again?.thread.updatedAt.getTime()).toBe(old.getTime());
  });

  it('prefers the newest non-empty document thread', async () => {
    const p = await newProject();
    const documentId = await newDoc(p.id);
    const a = await createThread(p.id, { documentId, title: 'a' });
    const b = await createThread(p.id, { documentId, title: 'b' });
    await say(a.id);
    await say(b.id);
    await setUpdated(a.id, ago(1000));
    await setUpdated(b.id, ago(5000));
    expect((await getOrCreateDocumentThread(db, { projectId: p.id, documentId }))?.thread.id).toBe(a.id);
  });

  it('ignores question-scoped threads and picks a whole-assignment tutor-hint thread', async () => {
    const p = await newProject();
    const documentId = await newDoc(p.id);
    const plain = await createThread(p.id, { documentId, title: 'plain' });
    await say(plain.id);
    await setUpdated(plain.id, ago(60_000));
    const q = await createThread(p.id, {
      documentId,
      title: 'q',
      mode: 'tutor-hint',
      assignmentQuestionId: randomUUID(),
    });
    await say(q.id);
    expect((await getOrCreateDocumentThread(db, { projectId: p.id, documentId }))?.thread.id).toBe(plain.id);
    const hint = await createThread(p.id, { documentId, title: 'hint', mode: 'tutor-hint' });
    await say(hint.id);
    expect((await getOrCreateDocumentThread(db, { projectId: p.id, documentId }))?.thread.id).toBe(hint.id);
  });

  it('does not reuse an empty thread of another mode', async () => {
    const p = await newProject();
    const documentId = await newDoc(p.id);
    const emptyHint = await createThread(p.id, { documentId, mode: 'tutor-hint' });
    const r = await getOrCreateDocumentThread(db, { projectId: p.id, documentId });
    expect(r?.created).toBe(true);
    expect(r?.thread.id).not.toBe(emptyHint.id);
    expect(r?.thread.mode).toBe('default');
  });

  it('does not reuse an explicitly titled empty thread', async () => {
    const p = await newProject();
    const documentId = await newDoc(p.id);
    const named = await createThread(p.id, { documentId, title: 'Named' });
    expect(
      await findEmptyThread(db, p.id, { documentId, questionId: null, mode: 'default' }),
    ).toBeUndefined();
    const r = await getOrCreateDocumentThread(db, { projectId: p.id, documentId });
    expect(r?.created).toBe(true);
    expect(r?.thread.id).not.toBe(named.id);
    expect(r?.thread.title).toBe('New chat');
  });

  it('returns null for another project, a non-uuid and an unknown id, and writes nothing', async () => {
    const p = await newProject();
    const other = await newProject();
    const foreign = await newDoc(other.id);
    expect(await getOrCreateDocumentThread(db, { projectId: p.id, documentId: foreign })).toBeNull();
    expect(await getOrCreateDocumentThread(db, { projectId: p.id, documentId: 'not-a-uuid' })).toBeNull();
    expect(await getOrCreateDocumentThread(db, { projectId: p.id, documentId: randomUUID() })).toBeNull();
    expect(await rowsFor(foreign)).toHaveLength(0);
    expect(await db.select().from(chatThreads).where(eq(chatThreads.projectId, p.id))).toHaveLength(0);
  });

  it('race: 8 concurrent calls on a fresh document create exactly one thread', async () => {
    const p = await newProject();
    const documentId = await newDoc(p.id);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => getOrCreateDocumentThread(db, { projectId: p.id, documentId })),
    );
    expect(await rowsFor(documentId)).toHaveLength(1);
    expect(results.filter((r) => r?.created).length).toBe(1);
    expect(new Set(results.map((r) => r?.thread.id)).size).toBe(1);
  });

  it('race: 8 concurrent calls with an existing empty thread insert nothing', async () => {
    const p = await newProject();
    const documentId = await newDoc(p.id);
    const empty = await createThread(p.id, { documentId });
    const results = await Promise.all(
      Array.from({ length: 8 }, () => getOrCreateDocumentThread(db, { projectId: p.id, documentId })),
    );
    expect(await rowsFor(documentId)).toHaveLength(1);
    expect(results.every((r) => r && !r.created && r.thread.id === empty.id)).toBe(true);
  });

  it('findEmptyThread returns what createThread reuses', async () => {
    const p = await newProject();
    const documentId = await newDoc(p.id);
    const plain = await createThread(p.id);
    expect(
      (await findEmptyThread(db, p.id, { documentId: null, questionId: null, mode: 'default' }))?.id,
    ).toBe(plain.id);
    expect((await createThread(p.id)).id).toBe(plain.id);
    const doc = await createThread(p.id, { documentId });
    expect((await findEmptyThread(db, p.id, { documentId, questionId: null, mode: 'default' }))?.id).toBe(
      doc.id,
    );
    expect((await createThread(p.id, { documentId })).id).toBe(doc.id);
  });
});
