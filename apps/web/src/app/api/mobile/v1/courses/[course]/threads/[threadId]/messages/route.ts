import { z } from 'zod';
import { aiConfigured } from '@/lib/ai/provider';
import { getThread, listMessages } from '@/lib/chat';
import { NDJSON_HEADERS } from '@/lib/chat-stream';
import { startChatTurn } from '@/lib/chat-turn';
import { resolveCourse } from '@/lib/mcp/courses';
import { mobileStreamShape, toMessage } from '@/lib/mobile/chat';
import { requireDevice } from '@/lib/mobile/device-auth';
import { fail, ok } from '@/lib/mobile/respond';
import { readIdempotencyKey } from '@/lib/mobile/uploads';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Ctx = { params: Promise<{ course: string; threadId: string }> };

const bodySchema = z.union([
  z.object({ question: z.string().trim().min(1).max(8000) }),
  z.object({ retry: z.literal(true) }),
]);

async function lookup(ctx: Ctx) {
  const { course, threadId } = await ctx.params;
  const project = await resolveCourse(course);
  if (project?.kind !== 'course') return { response: fail('not_found', 'Course not found') };
  // threadId is a uuid column: a malformed id must 404 here, not raise a database error.
  const thread = UUID.test(threadId) ? await getThread(project.id, threadId) : undefined;
  if (!thread) return { response: fail('not_found', 'Thread not found') };
  return { project, thread };
}

export async function GET(req: Request, ctx: Ctx) {
  const a = await requireDevice(req);
  if ('response' in a) return a.response;
  const found = await lookup(ctx);
  if ('response' in found) return found.response;
  return ok((await listMessages(found.thread.id)).map(toMessage));
}

export async function POST(req: Request, ctx: Ctx) {
  const a = await requireDevice(req);
  if ('response' in a) return a.response;
  const found = await lookup(ctx);
  if ('response' in found) return found.response;
  if (!aiConfigured()) return fail('ai_unavailable', 'AI is not configured on the server');
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return fail('invalid_request', 'Body must be JSON');
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return fail('invalid_request', 'Body must be { question } or { retry: true }');
  // Optional. Present but blank or too long is an error, not a silent fall back to an unkeyed question.
  let clientKey: string | undefined;
  if (req.headers.has('idempotency-key')) {
    if ('retry' in parsed.data)
      return fail('invalid_request', 'Idempotency-Key applies only to { question }');
    const key = readIdempotencyKey(req);
    if (!key) return fail('invalid_request', 'Idempotency-Key must be 1 to 255 characters');
    clientKey = key;
  }
  const turn = await startChatTurn({
    project: found.project,
    thread: found.thread,
    input: clientKey === undefined ? parsed.data : { ...parsed.data, clientKey },
    signal: req.signal,
    shape: mobileStreamShape(),
  });
  if (turn.kind === 'nothing-to-retry') return fail('invalid_request', 'Nothing to retry');
  if (turn.kind === 'busy')
    return fail('rate_limited', 'An answer to this question is still being written; retry shortly');
  if (turn.kind === 'key-reused')
    return fail(
      'invalid_request',
      'Idempotency-Key was already used for a different question in this thread',
    );
  if (turn.kind === 'not-last')
    return fail(
      'invalid_request',
      'This question is no longer the last in the thread; ask it again with a new Idempotency-Key',
    );
  return new Response(turn.stream, {
    headers: turn.replayed ? { ...NDJSON_HEADERS, 'idempotent-replayed': 'true' } : NDJSON_HEADERS,
  });
}
