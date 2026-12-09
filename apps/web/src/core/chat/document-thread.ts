import { and, desc, eq, exists, isNull, not, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { type ChatThread, chatMessages, chatThreads, documents } from '@/db/schema';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type ChatExecutor = Db | Tx;

/** The mode the web document Ask panel creates its chat with. */
export const DOCUMENT_THREAD_MODE = 'default';

// Same shape as core/projects/resolve.ts: a malformed id must never reach the uuid column.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Threads are per project today. When threads gain an owner, `ownerLogin` is added here and to the lock key,
 * and ownership is enforced where the project is resolved.
 */
export interface DocumentThreadScope {
  projectId: string;
  documentId: string;
}

/** The Ask panel's document scope: that document, not a homework question; any mode. */
export const inDocumentScope = (
  t: Pick<ChatThread, 'documentId' | 'assignmentQuestionId'>,
  documentId: string,
) => t.documentId === documentId && !t.assignmentQuestionId;

/** SQL: the thread has at least one message (a question was sent). */
const hasMessages = (exec: ChatExecutor) =>
  exists(exec.select({ x: sql`1` }).from(chatMessages).where(eq(chatMessages.threadId, chatThreads.id)));

/** Title every chat starts with until it is renamed. */
export const NEW_CHAT_TITLE = 'New chat';

/** The newest empty, untitled (`New chat`) thread in the exact scope (project, document, question, mode), if any. */
export async function findEmptyThread(
  exec: ChatExecutor,
  projectId: string,
  scope: { documentId: string | null; questionId: string | null; mode: string },
): Promise<{ id: string } | undefined> {
  const [empty] = await exec
    .select({ id: chatThreads.id })
    .from(chatThreads)
    .where(
      and(
        eq(chatThreads.projectId, projectId),
        scope.documentId === null
          ? isNull(chatThreads.documentId)
          : eq(chatThreads.documentId, scope.documentId),
        scope.questionId === null
          ? isNull(chatThreads.assignmentQuestionId)
          : eq(chatThreads.assignmentQuestionId, scope.questionId),
        eq(chatThreads.mode, scope.mode),
        eq(chatThreads.title, NEW_CHAT_TITLE),
        not(hasMessages(exec)),
      ),
    )
    .orderBy(desc(chatThreads.updatedAt))
    .limit(1);
  return empty;
}

/** The newest thread (with at least one message) in the document scope, if any. */
export async function findDocumentThread(
  exec: ChatExecutor,
  scope: DocumentThreadScope,
): Promise<ChatThread | undefined> {
  const [row] = await exec
    .select()
    .from(chatThreads)
    .where(
      and(
        eq(chatThreads.projectId, scope.projectId),
        eq(chatThreads.documentId, scope.documentId),
        isNull(chatThreads.assignmentQuestionId),
        hasMessages(exec),
      ),
    )
    .orderBy(desc(chatThreads.updatedAt), desc(chatThreads.id))
    .limit(1);
  return row;
}

/**
 * The thread the Ask panel opens for a document, or a new one. Picks the newest non-empty document thread; else
 * reuses the newest empty one (bumping `updatedAt`, as createThread does); else inserts. `created` is true only
 * for an insert. Returns null when the document is not in the project (or the id is not a uuid).
 *
 * A transaction-scoped advisory lock per (project, document) serialises concurrent callers, so two simultaneous
 * calls yield one row. No unique index can express this rule: several non-empty threads per document are legal.
 * Callers that use createThread directly are not locked and may still add a second empty thread; it is harmless.
 */
export async function getOrCreateDocumentThread(
  db: Db,
  scope: DocumentThreadScope,
): Promise<{ thread: ChatThread; created: boolean } | null> {
  if (!UUID_RE.test(scope.documentId) || !UUID_RE.test(scope.projectId)) return null;
  const key = `chat_threads:document:${scope.projectId}:${scope.documentId}`;
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    // FOR KEY SHARE: a concurrent document delete cannot break the insert's foreign key mid-call.
    const [doc] = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.id, scope.documentId), eq(documents.projectId, scope.projectId)))
      .for('key share')
      .limit(1);
    if (!doc) return null;

    const existing = await findDocumentThread(tx, scope);
    if (existing) return { thread: existing, created: false };

    const empty = await findEmptyThread(tx, scope.projectId, {
      documentId: scope.documentId,
      questionId: null,
      mode: DOCUMENT_THREAD_MODE,
    });
    if (empty) {
      const [reused] = await tx
        .update(chatThreads)
        .set({ updatedAt: new Date() })
        .where(eq(chatThreads.id, empty.id))
        .returning();
      if (reused) return { thread: reused, created: false };
    }
    const [row] = await tx
      .insert(chatThreads)
      .values({
        projectId: scope.projectId,
        title: NEW_CHAT_TITLE,
        documentId: scope.documentId,
        mode: DOCUMENT_THREAD_MODE,
      })
      .returning();
    if (!row) throw new Error('insert returned no row');
    return { thread: row, created: true };
  });
}
