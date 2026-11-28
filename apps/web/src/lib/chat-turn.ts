// One chat turn on top of chat.ts + answer(): shared by the web and mobile chat routes.

import { claimTurn, decideKeyedTurn, releaseTurn, turnToken } from '@/core/chat/idempotency';
import { db } from '@/db/client';
import type { ChatMessage, ChatThread, Project } from '@/db/schema';
import { answer } from '@/lib/ai/answer';
import {
  addMessage,
  dropFailedAfter,
  lastUserMessage,
  listMessages,
  renameThread,
  touchThread,
} from '@/lib/chat';
import { type ChatStreamShape, chatEventStream, replayEventStream, webStreamShape } from '@/lib/chat-stream';
import { projectBase } from '@/lib/projects';

export type TurnInput = { question: string; clientKey?: string } | { retry: true };

/**
 * What a turn request came to. `busy`: a live turn already holds this question (answer 429). `key-reused`: the
 * Idempotency-Key was already used for a different question. `not-last`: a failed keyed question that is no longer
 * the thread's last cannot be re-run in place.
 */
export type TurnResult =
  | { kind: 'stream'; stream: ReadableStream<Uint8Array>; replayed: boolean }
  | { kind: 'nothing-to-retry' }
  | { kind: 'busy' }
  | { kind: 'key-reused' }
  | { kind: 'not-last' };

/**
 * Runs one chat turn. A keyed question (`clientKey`) is idempotent per thread: a completed turn is replayed from
 * its stored rows (no model call), a failed or abandoned last turn is re-run for the same question row, and a
 * turn that is still running answers `busy`. A turn runs once at a time: a retry of a running turn is `busy` too.
 */
export async function startChatTurn(args: {
  project: Project;
  thread: ChatThread;
  input: TurnInput;
  signal?: AbortSignal;
  shape?: ChatStreamShape<ChatMessage>;
}): Promise<TurnResult> {
  const { project, thread, input, signal, shape } = args;
  const threadId = thread.id;
  // Claims on the turn's question row; released when the stream closes, or here when no stream is handed off.
  const tokens: string[] = [];
  let handedOff = false;
  try {
    let question: string;
    let userMsg: ChatMessage;
    let isNew = false;
    if ('retry' in input) {
      const last = await lastUserMessage(threadId);
      if (!last) return { kind: 'nothing-to-retry' };
      const token = turnToken(last.id);
      if (!claimTurn(token)) return { kind: 'busy' };
      tokens.push(token);
      await dropFailedAfter(threadId, last.createdAt);
      question = last.content;
      userMsg = last;
    } else if (input.clientKey !== undefined) {
      question = input.question;
      const d = await decideKeyedTurn(db, { threadId, question, key: input.clientKey });
      if (d.kind === 'replay') {
        const stream = replayEventStream(
          shape ?? webStreamShape<ChatMessage>(),
          d.user,
          d.answer,
          d.answer.fallback,
        );
        return { kind: 'stream', stream, replayed: true };
      }
      if (d.kind !== 'new' && d.kind !== 'rerun') return { kind: d.kind };
      tokens.push(d.token);
      userMsg = d.user;
      if (d.kind === 'rerun') await dropFailedAfter(threadId, d.user.createdAt);
      else isNew = true;
    } else {
      question = input.question;
      userMsg = await addMessage(threadId, { role: 'user', content: question });
      const token = turnToken(userMsg.id);
      claimTurn(token);
      tokens.push(token);
      isNew = true;
    }
    const history = (await listMessages(threadId))
      .filter((m) => !m.error && m.id !== userMsg.id)
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
    if (isNew && history.length === 0) await renameThread(threadId, question.slice(0, 80));

    const stream = chatEventStream<ChatMessage>({
      userMessage: userMsg,
      shape,
      onClose: () => {
        for (const t of tokens) releaseTurn(t);
      },
      run: (onDelta) =>
        answer({
          projectId: project.id,
          base: projectBase(project),
          projectName: project.name,
          question,
          history,
          documentId: thread.documentId,
          mode: thread.mode,
          course: project.kind === 'course',
          onDelta,
          signal,
        }),
      saveAnswer: async (res) => {
        const saved = await addMessage(threadId, {
          role: 'assistant',
          content: res.text,
          citations: res.citations,
          model: res.model,
          fallback: res.fallback ?? false,
          inputTokens: res.usage.input,
          outputTokens: res.usage.output,
          costUsd: res.costUsd,
          clientKey: userMsg.clientKey,
        });
        await touchThread(threadId);
        return saved;
      },
      saveFailure: (message, partial, meta) =>
        addMessage(threadId, {
          role: 'assistant',
          content: partial,
          error: message,
          errorKind: meta.kind,
          errorRetryable: meta.retryable,
          clientKey: userMsg.clientKey,
        }),
    });
    handedOff = true;
    return { kind: 'stream', stream, replayed: false };
  } finally {
    if (!handedOff) for (const t of tokens) releaseTurn(t);
  }
}
