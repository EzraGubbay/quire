import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { type ChatMessage, chatMessages } from '@/db/schema';
import type { ChatExecutor } from './document-thread';

/**
 * Idempotent chat turns. A client may attach a key to a question; sending the same key again must not ask the
 * model twice or store the question twice.
 *
 * Correctness comes from a transaction-scoped advisory lock per (thread, key): the lookup of the keyed question
 * and the decision (new, replay, re-run, in flight) run under it, so two concurrent requests with one key are
 * serialised and the second sees the first one's row. No unique index is involved: the partial index on
 * chat_messages only makes the lookup cheap.
 *
 * "In flight" is process-local: a set of turn tokens claimed while a turn runs. A keyed question with no answer
 * that no live turn holds was abandoned (restart or crash) and is treated like a failed turn. The app runs one
 * process; with a second replica, two processes could both re-run an abandoned turn (still one question row).
 *
 * Keys are scoped to a thread. Threads are per project today; when threads gain an owner, ownership is enforced
 * where the thread is resolved and nothing here changes.
 */

const g = globalThis as unknown as { __quireChatTurns?: Set<string> };
const claims = (): Set<string> => {
  g.__quireChatTurns ??= new Set();
  return g.__quireChatTurns;
};

/** The token a running turn holds, identified by its question row. */
export const turnToken = (userMessageId: string) => `turn:${userMessageId}`;

/** Takes the token; false when a live turn already holds it. Synchronous, so a claim cannot be raced. */
export function claimTurn(token: string): boolean {
  const set = claims();
  if (set.has(token)) return false;
  set.add(token);
  return true;
}

/** Frees the token. Releasing a token nobody holds is a no-op. */
export function releaseTurn(token: string): void {
  claims().delete(token);
}

export function isTurnClaimed(token: string): boolean {
  return claims().has(token);
}

export type KeyedTurnClass = 'new' | 'busy' | 'key-reused' | 'replay' | 'rerun' | 'not-last';

/**
 * What to do with a keyed question. `existing` is the stored question row for the key (if any), `answer` the
 * newest assistant row carrying the key, `inFlight` whether a live turn holds the question, and `isLast`
 * whether the question is the thread's last.
 */
export function classifyKeyedTurn(a: {
  question: string;
  existing?: Pick<ChatMessage, 'content'>;
  answer?: Pick<ChatMessage, 'error'>;
  inFlight: boolean;
  isLast: boolean;
}): KeyedTurnClass {
  if (!a.existing) return 'new';
  if (a.inFlight) return 'busy';
  if (a.existing.content !== a.question) return 'key-reused';
  if (a.answer && !a.answer.error) return 'replay';
  // Failed, aborted or abandoned: re-run in place, but only the last question (the answer lands at the bottom).
  return a.isLast ? 'rerun' : 'not-last';
}

export type KeyedTurn =
  | { kind: 'new'; user: ChatMessage; first: boolean; token: string }
  | { kind: 'rerun'; user: ChatMessage; token: string }
  | { kind: 'replay'; user: ChatMessage; answer: ChatMessage }
  | { kind: 'busy' | 'key-reused' | 'not-last' };

/** The question row stored for this (thread, key). */
export async function findKeyedQuestion(
  exec: ChatExecutor,
  threadId: string,
  key: string,
): Promise<ChatMessage | undefined> {
  const [row] = await exec
    .select()
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.threadId, threadId),
        eq(chatMessages.clientKey, key),
        eq(chatMessages.role, 'user'),
      ),
    )
    .orderBy(asc(chatMessages.createdAt), asc(chatMessages.id))
    .limit(1);
  return row;
}

/** The newest assistant row (answer or failed stub) of the keyed turn. */
export async function latestKeyedAnswer(
  exec: ChatExecutor,
  threadId: string,
  key: string,
): Promise<ChatMessage | undefined> {
  const [row] = await exec
    .select()
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.threadId, threadId),
        eq(chatMessages.clientKey, key),
        eq(chatMessages.role, 'assistant'),
      ),
    )
    .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
    .limit(1);
  return row;
}

/**
 * Decides a keyed question under the per-(thread, key) lock. On `new` the question row is inserted and on `new`
 * and `rerun` the turn token is claimed (the caller owns it and must `releaseTurn` it); nothing else is written.
 */
export async function decideKeyedTurn(
  db: Db,
  a: { threadId: string; question: string; key: string },
): Promise<KeyedTurn> {
  const lockKey = `chat_messages:idempotency:${a.threadId}:${a.key}`;
  let claimed: string | undefined;
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`);
      const existing = await findKeyedQuestion(tx, a.threadId, a.key);
      if (!existing) {
        const [{ n } = { n: 0 }] = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(chatMessages)
          .where(and(eq(chatMessages.threadId, a.threadId), isNull(chatMessages.error)));
        const [user] = await tx
          .insert(chatMessages)
          .values({ threadId: a.threadId, role: 'user', content: a.question, clientKey: a.key })
          .returning();
        if (!user) throw new Error('insert returned no row');
        const token = turnToken(user.id);
        claimTurn(token);
        claimed = token;
        return { kind: 'new', user, first: n === 0, token };
      }
      const token = turnToken(existing.id);
      const answer = await latestKeyedAnswer(tx, a.threadId, a.key);
      const [last] = await tx
        .select({ id: chatMessages.id })
        .from(chatMessages)
        .where(and(eq(chatMessages.threadId, a.threadId), eq(chatMessages.role, 'user')))
        .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
        .limit(1);
      const cls = classifyKeyedTurn({
        question: a.question,
        existing,
        answer,
        inFlight: isTurnClaimed(token),
        isLast: last?.id === existing.id,
      });
      if (cls === 'replay' && answer) return { kind: 'replay', user: existing, answer };
      if (cls === 'rerun') {
        claimTurn(token);
        claimed = token;
        return { kind: 'rerun', user: existing, token };
      }
      return { kind: cls as 'busy' | 'key-reused' | 'not-last' };
    });
  } catch (err) {
    if (claimed) releaseTurn(claimed);
    throw err;
  }
}
